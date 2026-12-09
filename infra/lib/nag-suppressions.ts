// cdk-nag AwsSolutions findings accepted on purpose, each with its reason.
import { Validations, type Stack } from "aws-cdk-lib";

export function suppressOverhead(stack: Stack): void {
  const acks = [
    { id: "AwsSolutions-IAM4", reason: "AWSLambdaBasicExecutionRole is the scoped CloudWatch Logs policy Lambda needs; it grants nothing else." },
    { id: "AwsSolutions-IAM5", reason: "Wildcards come from CDK grant helpers scoped to this bucket's objects and this table's indexes." },
    { id: "AwsSolutions-S1", reason: "Archive is private and written only by the ingest Lambda; CloudTrail covers management access, and a second log bucket would double the footprint." },
    { id: "AwsSolutions-APIG4", reason: "Public read-only API serving public satellite data; abuse is bounded by stage throttling (2 rps, burst 5) and a 90-day cap per request." },
    { id: "AwsSolutions-SNS2", reason: "CloudWatch alarms cannot publish to a topic encrypted with the AWS-managed SNS key, and a customer KMS key costs more than this whole stack." },
  ];
  for (const a of acks) Validations.of(stack).acknowledge(a);
}
