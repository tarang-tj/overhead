// Overhead backend: a 6-hourly ingest of the Amazon Leo + Starlink line into S3 and
// DynamoDB, and a small read-only HTTP API the site can chart from.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import { CfnStage, CorsHttpMethod, HttpApi, HttpMethod } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { AttributeType, BillingMode, Table } from "aws-cdk-lib/aws-dynamodb";
import { Rule, Schedule } from "aws-cdk-lib/aws-events";
import { LambdaFunction } from "aws-cdk-lib/aws-events-targets";
import { Architecture, Runtime } from "aws-cdk-lib/aws-lambda";
import { NodejsFunction, OutputFormat } from "aws-cdk-lib/aws-lambda-nodejs";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { BlockPublicAccess, Bucket, BucketEncryption, StorageClass } from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";
import { Monitoring } from "./monitoring.ts";

const INFRA_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

export interface OverheadStackProps extends StackProps {
  allowedOrigins: string[];
  alertEmail?: string;
}

export class OverheadStack extends Stack {
  constructor(scope: Construct, id: string, props: OverheadStackProps) {
    super(scope, id, props);

    // History is the product, so the data stores outlive a `cdk destroy`.
    const bucket = new Bucket(this, "Archive", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true, // state/<key>.json is overwritten each run; versions make a bad run recoverable
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        { prefix: "raw/", transitions: [{ storageClass: StorageClass.GLACIER_INSTANT_RETRIEVAL, transitionAfter: Duration.days(30) }] },
        { noncurrentVersionExpiration: Duration.days(30) },
      ],
    });

    const table = new Table(this, "Line", {
      partitionKey: { name: "PK", type: AttributeType.STRING },
      sortKey: { name: "SK", type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const fn = (name: string, entry: string, opts: { memorySize: number; timeout: Duration; retryAttempts?: number }) =>
      new NodejsFunction(this, name, {
        entry: join(INFRA_DIR, entry),
        handler: "handler",
        runtime: Runtime.NODEJS_26_X,
        architecture: Architecture.ARM_64,
        ...opts,
        // esbuild runs from infra/; it still follows imports up into the site's shared math
        // (tools/lib, web/orbit), and satellite.js resolves from the repo root's dependencies.
        projectRoot: INFRA_DIR,
        depsLockFilePath: join(INFRA_DIR, "package-lock.json"),
        bundling: {
          format: OutputFormat.ESM,
          target: "node26",
          minify: true,
          sourceMap: true,
          externalModules: ["@aws-sdk/*"], // provided by the Lambda runtime
        },
        environment: { BUCKET_NAME: bucket.bucketName, TABLE_NAME: table.tableName, NODE_OPTIONS: "--enable-source-maps" },
        logGroup: new LogGroup(this, `${name}Logs`, { retention: RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
      });

    // Ingest: parses ~10 MB of CelesTrak JSON per run, so it gets memory (and the CPU that comes with it).
    // No retries anywhere (Lambda async retries default to 2, EventBridge delivery retries too): a retry
    // would re-download from CelesTrak, which their usage policy asks us not to do. Next run is 6 h away.
    const ingest = fn("Ingest", "lambda/ingest/handler.ts", { memorySize: 1024, timeout: Duration.minutes(3), retryAttempts: 0 });
    // Read + put only: no DeleteObject(Version), so a bad run cannot erase the versioned history.
    bucket.grantRead(ingest);
    bucket.grantPut(ingest);
    table.grantWriteData(ingest);
    new Rule(this, "Every6Hours", {
      schedule: Schedule.rate(Duration.hours(6)),
      targets: [new LambdaFunction(ingest, { retryAttempts: 0 })],
    });

    const api = fn("Api", "lambda/api/handler.ts", { memorySize: 256, timeout: Duration.seconds(10) });
    table.grantReadData(api);

    const httpApi = new HttpApi(this, "HttpApi", {
      description: "Overhead line history (read-only)",
      corsPreflight: { allowOrigins: props.allowedOrigins, allowMethods: [CorsHttpMethod.GET], maxAge: Duration.hours(1) },
    });
    httpApi.addRoutes({ path: "/v1/{proxy+}", methods: [HttpMethod.GET], integration: new HttpLambdaIntegration("ApiInt", api) });

    // Throttle and access-log the default stage (escape hatch: the L2 stage does not expose both).
    const accessLogs = new LogGroup(this, "ApiAccessLogs", { retention: RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY });
    const stage = httpApi.defaultStage!.node.defaultChild as CfnStage;
    stage.defaultRouteSettings = { throttlingRateLimit: 2, throttlingBurstLimit: 5 };
    stage.accessLogSettings = {
      destinationArn: accessLogs.logGroupArn,
      format: JSON.stringify({
        requestId: "$context.requestId", ip: "$context.identity.sourceIp", time: "$context.requestTime",
        route: "$context.routeKey", path: "$context.path", status: "$context.status", latency: "$context.responseLatency",
      }),
    };

    new Monitoring(this, "Monitoring", { ingest, api, httpApi, alertEmail: props.alertEmail });

    new CfnOutput(this, "ApiUrl", { value: httpApi.apiEndpoint });
    new CfnOutput(this, "IngestFunctionName", { value: ingest.functionName });
    new CfnOutput(this, "BucketName", { value: bucket.bucketName });
    new CfnOutput(this, "TableName", { value: table.tableName });
  }
}
