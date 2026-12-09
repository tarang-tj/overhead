// Alarms, alert topic, a cost guardrail and a small dashboard for the Overhead backend.
import { Duration, Stack } from "aws-cdk-lib";
import type { HttpApi } from "aws-cdk-lib/aws-apigatewayv2";
import { CfnBudget } from "aws-cdk-lib/aws-budgets";
import {
  Alarm, ComparisonOperator, Dashboard, GraphWidget, Metric, TreatMissingData,
} from "aws-cdk-lib/aws-cloudwatch";
import { SnsAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import type { IFunction } from "aws-cdk-lib/aws-lambda";
import { Topic } from "aws-cdk-lib/aws-sns";
import { EmailSubscription } from "aws-cdk-lib/aws-sns-subscriptions";
import { Construct } from "constructs";

export interface MonitoringProps {
  ingest: IFunction;
  api: IFunction;
  httpApi: HttpApi;
  alertEmail?: string;
}

export class Monitoring extends Construct {
  readonly alarms: Alarm[];

  constructor(scope: Construct, id: string, props: MonitoringProps) {
    super(scope, id);
    const topic = new Topic(this, "Alerts", { enforceSSL: true });
    if (props.alertEmail) topic.addSubscription(new EmailSubscription(props.alertEmail));

    // One staleness alarm per constellation, so Starlink failing cannot hide behind Leo succeeding.
    // 13 one-hour periods, all required: with a 12 h period CloudWatch judges on the last real
    // datapoint and ignores missing data, which delays the page to 24-36 h.
    const stale = (c: string) => new Alarm(this, `LineStale-${c}`, {
      alarmDescription: `No ${c} snapshot written in 13 h (two missed 6-hourly runs)`,
      metric: new Metric({
        namespace: "Overhead", metricName: "SnapshotsWritten", dimensionsMap: { Constellation: c },
        statistic: "Sum", period: Duration.hours(1),
      }),
      threshold: 1, evaluationPeriods: 13, datapointsToAlarm: 13,
      comparisonOperator: ComparisonOperator.LESS_THAN_THRESHOLD, treatMissingData: TreatMissingData.BREACHING,
    });

    this.alarms = [
      stale("leo"),
      stale("starlink"),
      new Alarm(this, "IngestErrors", {
        alarmDescription: "Ingest Lambda threw (CelesTrak non-200, truncated feed, or storage error)",
        metric: props.ingest.metricErrors({ period: Duration.hours(1), statistic: "Sum" }),
        threshold: 1, evaluationPeriods: 1,
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: TreatMissingData.NOT_BREACHING,
      }),
      new Alarm(this, "Api5xx", {
        alarmDescription: "API returned 5 or more server errors in 5 minutes",
        metric: props.httpApi.metricServerError({ period: Duration.minutes(5), statistic: "Sum" }),
        threshold: 5, evaluationPeriods: 1,
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: TreatMissingData.NOT_BREACHING,
      }),
    ];
    for (const a of this.alarms) a.addAlarmAction(new SnsAction(topic));

    // Cost guardrail: email at 80% of a $5 month. Budgets need a subscriber, so only with an email.
    if (props.alertEmail) {
      new CfnBudget(this, "MonthlyBudget", {
        budget: { budgetName: `${Stack.of(this).stackName}-monthly`, budgetType: "COST", timeUnit: "MONTHLY", budgetLimit: { amount: 5, unit: "USD" } },
        notificationsWithSubscribers: [{
          notification: { notificationType: "ACTUAL", comparisonOperator: "GREATER_THAN", threshold: 80, thresholdType: "PERCENTAGE" },
          subscribers: [{ subscriptionType: "EMAIL", address: props.alertEmail }],
        }],
      });
    }

    const stage = (name: string) => ["leo", "starlink"].map((c) => new Metric({
      namespace: "Overhead", metricName: name, dimensionsMap: { Constellation: c },
      statistic: "Maximum", period: Duration.hours(6), label: `${c} ${name}`,
    }));
    new Dashboard(this, "Dashboard", {
      dashboardName: `${Stack.of(this).stackName}-line`,
      widgets: [[
        new GraphWidget({ title: "Satellites in orbit", left: stage("InOrbit"), width: 8 }),
        new GraphWidget({ title: "Raising (work in progress)", left: stage("Raising"), width: 8 }),
        new GraphWidget({ title: "Line events per run", left: stage("LineEvents"), width: 8 }),
      ], [
        new GraphWidget({ title: "Ingest duration (ms)", left: [props.ingest.metricDuration({ statistic: "Maximum", period: Duration.hours(6) })], width: 12 }),
        new GraphWidget({ title: "API requests", left: [props.httpApi.metricCount({ period: Duration.hours(1) })], width: 12 }),
      ]],
    });
  }
}
