import { createHash, createHmac, randomUUID } from "node:crypto";
import { usageCloudAction } from "@getpaseo/protocol/usage-plans";
import type { UsageSourceTemplate } from "@getpaseo/protocol/messages";

function sha256(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

function hmac(key: string | Buffer, text: string) {
  return createHmac("sha256", key).update(text).digest();
}

interface Account {
  template: UsageSourceTemplate;
  endpoint: string;
  apiKey: string;
  accessKeyId?: string;
}

// Only the read action and parameters for the selected product are signed. Never accept a
// caller-provided method, path, header or payload. The vault validates the exact URL on load.
export function usageRequest(
  { template, endpoint, apiKey, accessKeyId }: Account,
  now = new Date(),
  nonce: string = randomUUID(),
) {
  const action = usageCloudAction(template);
  if (!action) {
    return {
      headers: {
        Authorization: template === "glm" || template === "zai" ? apiKey : `Bearer ${apiKey}`,
      },
    };
  }
  if (!accessKeyId) throw new Error("Missing access key ID");
  const url = new URL(endpoint);
  const iso = now.toISOString().slice(0, 19) + "Z";
  const tencent = template === "tencent" || template === "tencent-hy";
  const aliyun = template === "bailian";
  const body = aliyun
    ? undefined
    : JSON.stringify(
        tencent
          ? { ProductType: template === "tencent" ? "personal" : "personal-hunyuan" }
          : { Plan: template === "volcengine" ? "CodingPlan" : "AgentPlan" },
      );
  const method = aliyun ? "GET" : "POST";
  const digest = sha256(body ?? "");
  const headers: Record<string, string> = { host: url.host };
  let algorithm: string;
  let signingKey: Buffer | string;
  let scope = "";
  let timestamp = "";
  if (aliyun) {
    algorithm = "ACS3-HMAC-SHA256";
    signingKey = apiKey;
    headers["x-acs-action"] = action;
    headers["x-acs-version"] = "2026-02-10";
    headers["x-acs-date"] = iso;
    headers["x-acs-content-sha256"] = digest;
    headers["x-acs-signature-nonce"] = nonce;
  } else {
    headers["content-type"] = "application/json";
    if (tencent) {
      algorithm = "TC3-HMAC-SHA256";
      timestamp = String(Math.floor(now.getTime() / 1000));
      const date = iso.slice(0, 10);
      scope = date + "/tokenhub/tc3_request";
      signingKey = hmac(hmac(hmac("TC3" + apiKey, date), "tokenhub"), "tc3_request");
    } else {
      algorithm = "HMAC-SHA256";
      timestamp = iso.replace(/[-:]/g, "");
      const date = timestamp.slice(0, 8);
      scope = date + "/cn-beijing/ark/request";
      signingKey = hmac(hmac(hmac(hmac(apiKey, date), "cn-beijing"), "ark"), "request");
      headers["x-date"] = timestamp;
      headers["x-content-sha256"] = digest;
    }
  }
  const names = Object.keys(headers).sort();
  const signed = names.join(";");
  const canonical = [
    method,
    url.pathname,
    url.search.slice(1),
    names.map((name) => name + ":" + headers[name] + "\n").join(""),
    signed,
    digest,
  ].join("\n");
  const toSign = aliyun
    ? [algorithm, sha256(canonical)]
    : [algorithm, timestamp, scope, sha256(canonical)];
  const signature = hmac(signingKey, toSign.join("\n")).toString("hex");
  if (tencent) {
    headers["x-tc-action"] = action;
    headers["x-tc-version"] = "2026-03-22";
    headers["x-tc-region"] = "ap-guangzhou";
    headers["x-tc-timestamp"] = timestamp;
  }
  headers.Authorization = [
    algorithm + " Credential=" + accessKeyId + (scope ? "/" + scope : ""),
    "SignedHeaders=" + signed,
    "Signature=" + signature,
  ].join(aliyun ? "," : ", ");
  return { method, headers, body };
}
