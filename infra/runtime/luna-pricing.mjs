// Standard global USD rates checked 2026-11-02; keep tariff versions immutable.
export const lunaPricing = Object.freeze({version:20261102,input:0.10,cachedInput:0.01,write30m:0.125,write12h:0.25,output:0.50,source:"https://developers.openai.com/api/docs/models/gpt-6-luna"});
const object=v=>v&&typeof v==="object"&&!Array.isArray(v)?v:{};
const count=v=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:undefined;
/** Numeric allowlist only: never persist the provider response or its text. */
export function lunaCounts(value){
 const v=object(value),i=object(v.input_tokens_details??v.prompt_tokens_details),o=object(v.output_tokens_details??v.completion_tokens_details),w=object(i.cache_write_tokens_details);
 return Object.fromEntries(Object.entries({inputTokens:count(v.input_tokens??v.prompt_tokens),outputTokens:count(v.output_tokens??v.completion_tokens),totalTokens:count(v.total_tokens),cachedTokens:count(i.cached_tokens),cacheWriteTokens:count(i.cache_write_tokens),reasoningTokens:count(o.reasoning_tokens),writes30m:count(w.ttl_30m_tokens),writes12h:count(w.ttl_12h_tokens)}).filter(([,v])=>v!==undefined));
}
/** Reads and writes are disjoint input subsets; reasoning is included in output. */
export function priceLunaUsage(value,{strict=true,writeTtl="30m"}={}){
 const raw=object(value),details=object(raw.input_tokens_details??raw.prompt_tokens_details),c=lunaCounts(value);
 const bad=reason=>({...c,nanoUsd:null,complete:false,cacheUnknown:c.cachedTokens===undefined,reason});
 if(c.inputTokens===undefined||c.outputTokens===undefined)return bad("missing_tokens");
 if(c.totalTokens!==undefined&&c.totalTokens!==c.inputTokens+c.outputTokens)return bad("invalid_tokens");
 if(strict&&c.totalTokens===undefined)return bad("missing_total");
 if(strict&&(c.cachedTokens===undefined||c.cacheWriteTokens===undefined))return bad("missing_cache");
 if(strict&&c.reasoningTokens===undefined)return bad("missing_reasoning");
 if((details.cached_tokens!==undefined&&c.cachedTokens===undefined)||(details.cache_write_tokens!==undefined&&c.cacheWriteTokens===undefined))return bad("invalid_cache");
 if(Object.entries(details).some(([k,v])=>/creat|writ/i.test(k)&&!["cache_write_tokens","cache_write_tokens_details"].includes(k)&&Number(v)>0))return bad("invalid_cache");
 const split=object(details.cache_write_tokens_details),writes=c.cacheWriteTokens??0,hasSplit=details.cache_write_tokens_details!==undefined;
 const a=hasSplit?c.writes30m:writeTtl==="30m"?writes:writeTtl==="12h"?0:undefined;
 const b=hasSplit?c.writes12h:writeTtl==="12h"?writes:writeTtl==="30m"?0:undefined;
 if(a===undefined||b===undefined||a+b!==writes||Object.keys(split).some(k=>!["ttl_30m_tokens","ttl_12h_tokens"].includes(k))||(c.cachedTokens??0)+writes>c.inputTokens||(c.reasoningTokens??0)>c.outputTokens)return bad("invalid_cache");
 const long=c.inputTokens>272000;
 const usd=((c.inputTokens-(c.cachedTokens??0)-writes)*lunaPricing.input+(c.cachedTokens??0)*lunaPricing.cachedInput+a*lunaPricing.write30m+b*lunaPricing.write12h)*(long?2:1)/1e6+c.outputTokens*lunaPricing.output*(long?1.5:1)/1e6;
 if(!Number.isSafeInteger(Math.round(usd*1e9)))return bad("invalid_tokens");
 return {...c,cachedTokens:c.cachedTokens??0,writes30m:a,writes12h:b,nanoUsd:Math.round(usd*1e9),complete:c.totalTokens!==undefined&&c.cachedTokens!==undefined&&c.cacheWriteTokens!==undefined&&c.reasoningTokens!==undefined,cacheUnknown:c.cachedTokens===undefined,reason:null};
}
