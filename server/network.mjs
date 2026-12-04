import { ProxyAgent, EnvHttpProxyAgent, fetch as proxyFetch } from "undici";
import { agentConfig } from "./agent-store.mjs";

export async function remoteFetch(url, options = {}, userId = "1") {
  const proxyUrl = agentConfig(userId).proxyUrl || process.env.AGENT_PROXY_URL || "";
  const envProxy = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY || "";
  const cacheKey = JSON.stringify([proxyUrl, envProxy, process.env.http_proxy || process.env.HTTP_PROXY, process.env.no_proxy || process.env.NO_PROXY]);
  const dispatchers = globalThis.__gaojianOutboundProxyDispatchers ||= new Map();
  let entry = dispatchers.get(cacheKey);
  if (!entry && (proxyUrl || envProxy)) {
    entry = { dispatcher: proxyUrl ? new ProxyAgent(proxyUrl) : new EnvHttpProxyAgent() };
    dispatchers.set(cacheKey, entry);
    while (dispatchers.size > 16) {
      const [oldKey, old] = dispatchers.entries().next().value;
      if (oldKey === cacheKey && dispatchers.size === 1) break;
      dispatchers.delete(oldKey);
      old.dispatcher.close().catch(() => {});
    }
  }
  try {
    return await proxyFetch(url, {
      ...options,
      ...(entry ? { dispatcher: entry.dispatcher } : {}),
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    const cause = error.cause;
    const codes = [error.code, cause?.code, ...(cause?.errors || []).map(item => item.code)];
    let message = "服务器无法连接模型服务，请检查出站代理和网络。";
    if (error.name === "TimeoutError" || codes.some(code => ["UND_ERR_CONNECT_TIMEOUT", "ETIMEDOUT"].includes(code)))
      message = "服务器连接模型服务超时，请检查出站代理或网络。";
    else if (codes.some(code => ["ENOTFOUND", "EAI_AGAIN"].includes(code)))
      message = "服务器无法解析模型服务地址，请检查端点和 DNS。";
    else if (codes.includes("ECONNREFUSED"))
      message = "模型服务或出站代理拒绝连接，请检查地址和端口。";
    else if (codes.some(code => /CERT|TLS/.test(String(code))))
      message = "模型服务的 TLS 证书验证失败，请检查服务器证书配置。";
    throw Object.assign(new Error(message, { cause: error }), { status: 502 });
  }
}
