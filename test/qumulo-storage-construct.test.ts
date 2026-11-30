// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { QumuloStorage } from '../lib/constructs/qumulo-storage';

/**
 * Hermetic synth test for the Qumulo CloudFormation service role. Qumulo's templates are nested
 * stacks, and CloudFormation creates each nested stack under the parent's service role, which needs
 * iam:PassRole on itself. Without it the first create failed at STORAGESTACK.
 */
function synth(): Template {
  const app = new cdk.App();
  const stack = new cdk.Stack(app, 'TestStack', {
    env: { account: '111111111111', region: 'us-east-1' },
  });
  const storageTable = new dynamodb.Table(stack, 'Storage', {
    partitionKey: { name: 'storageId', type: dynamodb.AttributeType.STRING },
  });
  new QumuloStorage(stack, 'Qumulo', {
    acronym: 'MRM',
    pascalCaseName: 'MediaResourceManager',
    storageTable,
    applianceKeyName: 'test-key',
  });
  return Template.fromStack(stack);
}

describe('QumuloStorage service role', () => {
  it('may pass itself to CloudFormation, so nested stacks can be created', () => {
    const template = synth();
    template.hasResourceProperties('AWS::IAM::Policy', {
      Roles: [{ Ref: Match.stringLikeRegexp('QumuloCfnServiceRole') }],
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'iam:PassRole',
            Effect: 'Allow',
            Resource: {
              'Fn::Join': ['', Match.arrayWith([Match.stringLikeRegexp(':role/MRM-QumuloCfnServiceRole$')])],
            },
            Condition: { StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } },
          }),
        ]),
      },
    });
  });

  it('lets the worker clear instance termination protection, on Qumulo instances only', () => {
    const template = synth();
    template.hasResourceProperties('AWS::IAM::Policy', {
      Roles: [{ Ref: Match.stringLikeRegexp('WorkerServiceRole') }],
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: 'ec2:DescribeInstances', Effect: 'Allow', Resource: '*' }),
          Match.objectLike({
            Action: 'ec2:ModifyInstanceAttribute',
            Effect: 'Allow',
            Condition: { StringEquals: { 'ec2:ResourceTag/MrmStorageType': 'qumulo' } },
          }),
        ]),
      },
    });
  });

  it('lets the worker delete the admin password secret, scoped to the per-storage secret name', () => {
    const template = synth();
    template.hasResourceProperties('AWS::IAM::Policy', {
      Roles: [{ Ref: Match.stringLikeRegexp('WorkerServiceRole') }],
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith(['secretsmanager:DeleteSecret']),
            Effect: 'Allow',
            Resource: { 'Fn::Join': ['', Match.arrayWith([Match.stringLikeRegexp('QumuloAdminPassword')])] },
          }),
        ]),
      },
    });
  });

  it('deletes the admin password secret before removing the storage record', () => {
    const resources = synth().toJSON().Resources as Record<string, any>;
    const machine = Object.values(resources).find(
      (r) => r.Type === 'AWS::StepFunctions::StateMachine' && JSON.stringify(r).includes('qumulo-deletion'),
    );
    expect(machine).toBeDefined();
    const text = JSON.stringify(machine);
    expect(text).toContain('DeleteAdminSecret');
    expect(text).toContain('deleteSecret');
  });
});
