// AWS adapter for the storage ports: S3 for raw archives + per-satellite state,
// DynamoDB (single table, on-demand) for the line history and events.
//   snapshots: PK = LINE#<key>,   SK = <iso time>
//   events:    PK = EVENTS#<key>, SK = <since>#<norad>#<type>, where since is the baseline run the
//              event was diffed against: a retry after a partial failure diffs against the same
//              baseline (state is written last), so it overwrites instead of duplicating.
import { gzipSync } from "node:zlib";
import { GetObjectCommand, NoSuchKey, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  BatchWriteCommand, DynamoDBDocumentClient, PutCommand, QueryCommand, type QueryCommandInput,
} from "@aws-sdk/lib-dynamodb";
import type { LineEvent, LineKey, LineReader, LineState, LineStore, Snapshot } from "./types.ts";

const strip = <T>(item: Record<string, unknown>): T => {
  const { PK: _pk, SK: _sk, ...rest } = item;
  return rest as T;
};

export class AwsLineStore implements LineStore, LineReader {
  private readonly s3: S3Client;
  private readonly ddb: DynamoDBDocumentClient;
  private readonly bucket: string;
  private readonly table: string;

  constructor(bucket: string, table: string, s3 = new S3Client({}), ddb = new DynamoDBClient({})) {
    this.bucket = bucket;
    this.table = table;
    this.s3 = s3;
    this.ddb = DynamoDBDocumentClient.from(ddb, { marshallOptions: { removeUndefinedValues: true } });
  }

  async readState(key: LineKey): Promise<LineState | null> {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: `state/${key}.json` }));
      return JSON.parse(await res.Body!.transformToString()) as LineState;
    } catch (e) {
      if (e instanceof NoSuchKey) return null;
      throw e;
    }
  }

  async writeState(key: LineKey, state: LineState): Promise<void> {
    await this.s3.send(new PutObjectCommand({
      Bucket: this.bucket, Key: `state/${key}.json`, Body: JSON.stringify(state), ContentType: "application/json",
    }));
  }

  /** Raw CelesTrak responses, gzipped (about 10 MB of JSON per run shrinks roughly 8x). */
  async archiveRaw(path: string, body: unknown): Promise<void> {
    await this.s3.send(new PutObjectCommand({
      Bucket: this.bucket, Key: path, Body: gzipSync(JSON.stringify(body)),
      ContentType: "application/json", ContentEncoding: "gzip",
    }));
  }

  async putSnapshot(s: Snapshot): Promise<void> {
    await this.ddb.send(new PutCommand({ TableName: this.table, Item: { PK: `LINE#${s.key}`, SK: s.at, ...s } }));
  }

  /** BatchWrite in 25s, retrying unprocessed items with backoff (throttling on a cold table). */
  async putEvents(events: LineEvent[]): Promise<void> {
    for (let i = 0; i < events.length; i += 25) {
      let requests: unknown[] = events.slice(i, i + 25).map((e) => ({
        PutRequest: { Item: { PK: `EVENTS#${e.key}`, SK: `${e.since}#${e.noradId}#${e.type}`, ...e } },
      }));
      for (let attempt = 0; requests.length > 0; attempt++) {
        if (attempt >= 6) throw new Error(`DynamoDB left ${requests.length} event writes unprocessed`);
        if (attempt > 0) await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
        const res = await this.ddb.send(new BatchWriteCommand({ RequestItems: { [this.table]: requests as never } }));
        requests = res.UnprocessedItems?.[this.table] ?? [];
      }
    }
  }

  private async queryAll<T>(input: QueryCommandInput): Promise<T[]> {
    const out: T[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const res = await this.ddb.send(new QueryCommand({ ...input, ExclusiveStartKey: start }));
      for (const item of res.Items ?? []) out.push(strip<T>(item));
      start = input.Limit ? undefined : res.LastEvaluatedKey;
    } while (start);
    return out;
  }

  snapshotsSince(key: LineKey, sinceIso: string): Promise<Snapshot[]> {
    return this.queryAll<Snapshot>({
      TableName: this.table,
      KeyConditionExpression: "PK = :pk AND SK >= :since",
      ExpressionAttributeValues: { ":pk": `LINE#${key}`, ":since": sinceIso },
    });
  }

  async latestSnapshot(key: LineKey): Promise<Snapshot | null> {
    const [s] = await this.queryAll<Snapshot>({
      TableName: this.table, KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": `LINE#${key}` }, ScanIndexForward: false, Limit: 1,
    });
    return s ?? null;
  }

  recentEvents(key: LineKey, limit: number): Promise<LineEvent[]> {
    return this.queryAll<LineEvent>({
      TableName: this.table, KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": `EVENTS#${key}` }, ScanIndexForward: false, Limit: limit,
    });
  }
}
