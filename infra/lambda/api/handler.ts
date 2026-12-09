// HTTP API (payload v2) entry point. CORS is handled by API Gateway, not here.
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { AwsLineStore } from "../shared/aws-store.ts";
import { route } from "./routes.ts";

const store = new AwsLineStore(process.env.BUCKET_NAME!, process.env.TABLE_NAME!);

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const res = await route(
      event.requestContext.http.method, event.rawPath, event.queryStringParameters ?? {}, store,
    );
    return {
      statusCode: res.status,
      headers: {
        "content-type": "application/json",
        "cache-control": res.cacheSeconds > 0 ? `public, max-age=${res.cacheSeconds}` : "no-store",
      },
      body: JSON.stringify(res.body),
    };
  } catch (e) {
    // Log the detail, return a generic 500 (no stack traces or table names to callers).
    console.error("api error", e);
    return { statusCode: 500, headers: { "content-type": "application/json" }, body: '{"error":"internal error"}' };
  }
}
