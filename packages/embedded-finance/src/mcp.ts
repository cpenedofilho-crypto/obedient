import type { FinanceContext } from "./authorized-tools.js";
import { invokeFinancialTool } from "./authorized-tools.js";

// In-process MCP JSON-RPC adapter. Authentication and approval MUST be validated
// by the host and injected as trusted context, never read from tool arguments.
type JsonRpcRequest = { jsonrpc: "2.0"; id?: string | number; method: string; params?: unknown };
type JsonRpcResult = { jsonrpc: "2.0"; id: string | number; result?: unknown; error?: { code: number; message: string } };
const tools = [
  { name: "finance.ronda.preview", description: "Fictional Ronda restaurant cash-flow preview; no real services.", inputSchema: {type:"object",properties:{},additionalProperties:false} },
  { name: "finance.cash_flow.preview", description: "Calculate fictional amounts in BRL cents.", inputSchema: {type:"object",properties:{cash:{type:"integer",minimum:0},inflows:{type:"integer",minimum:0},outflows:{type:"integer",minimum:0},reserve:{type:"integer",minimum:0}},required:["cash","inflows","outflows","reserve"],additionalProperties:false} },
] as const;
export function handleFinanceMcp(request: JsonRpcRequest, context: FinanceContext): JsonRpcResult | null {
  if (request.id === undefined) return null;
  const error = (code: number, message: string): JsonRpcResult => ({jsonrpc:"2.0",id:request.id!,error:{code,message}});
  if (request.jsonrpc !== "2.0") return error(-32600,"Invalid JSON-RPC version");
  if (request.method === "initialize") return {jsonrpc:"2.0",id:request.id,result:{protocolVersion:"2025-06-18",capabilities:{tools:{}},serverInfo:{name:"obedient-embedded-finance-simulator",version:"0.1.0"}}};
  if (request.method === "ping") return {jsonrpc:"2.0",id:request.id,result:{}};
  if (request.method === "tools/list") return {jsonrpc:"2.0",id:request.id,result:{tools}};
  if (request.method !== "tools/call") return error(-32601,"Method not found");
  const p = request.params;
  if (!p || typeof p !== "object") return error(-32602,"Invalid parameters");
  const values = p as Record<string,unknown>;
  if (values.name !== "finance.ronda.preview" && values.name !== "finance.cash_flow.preview") return error(-32602,"Unknown tool");
  const args = values.arguments;
  if (values.name === "finance.cash_flow.preview") {
    if (!args || typeof args !== "object") return error(-32602,"Invalid financial input");
    const numbers = args as Record<string,unknown>;
    if (!["cash","inflows","outflows","reserve"].every(k => typeof numbers[k] === "number")) return error(-32602,"Financial inputs must be numbers");
  }
  try {
    const result = values.name === "finance.ronda.preview"
      ? invokeFinancialTool("finance.ronda.preview",context)
      : invokeFinancialTool("finance.cash_flow.preview",context,args as {cash:number;inflows:number;outflows:number;reserve:number});
    return {jsonrpc:"2.0",id:request.id,result:{content:[{type:"text",text:JSON.stringify(result)}],isError:false}};
  } catch (e) {
    // Never expose internal details through the MCP protocol.
    if (e instanceof Error && e.message === "FINANCE_SIMULATION_NOT_AUTHORIZED") return error(-32001,"Not authorized");
    return error(-32602,"Invalid or unavailable simulation");
  }
}
