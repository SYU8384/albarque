import type {ModelTool} from "./direct-provider";

export const arithmeticTool:ModelTool={type:"function",function:{name:"calculate",description:"Calculate arithmetic deterministically. Use this tool for calculations instead of guessing numeric answers. Pass the original expression using numbers, parentheses and + - * / only; returns the computed result. Bounded IEEE-754 arithmetic, not symbolic math or arbitrary code.",parameters:{type:"object",properties:{expression:{type:"string",maxLength:256}},required:["expression"],additionalProperties:false}}};

/** A bounded recursive-descent parser. Never evaluates JavaScript or source instructions. */
export function calculateExpression(expression:unknown):{expression:string;result:number}{
 const invalid=():never=>{throw new Error("CALCULATION_INVALID");};
 if(typeof expression!=="string"||!expression.trim()||expression.length>256)return invalid();
 const text=expression;let offset=0,steps=0;
 const skip=()=>{while(/\s/.test(text[offset]??"")&&offset<text.length)offset++;};
 const checked=(value:number)=>{if(!Number.isFinite(value)||Math.abs(value)>Number.MAX_SAFE_INTEGER)return invalid();return value;};
 function atom(depth:number):number{
  if(depth>32||++steps>128)return invalid();skip();const ch=text[offset];
  if(ch==="+"||ch==="-"){offset++;return checked((ch==="-"?-1:1)*atom(depth+1));}
  if(ch==="("){offset++;const result=sum(depth+1);skip();if(text[offset++]!==")")return invalid();return result;}
  const match=/^(?:\d+(?:\.\d+)?|\.\d+)/.exec(text.slice(offset));if(!match)return invalid();offset+=match[0].length;return checked(Number(match[0]));
 }
 function product(depth:number):number{
  let value=atom(depth);for(;;){skip();const op=text[offset];if(op!=="*"&&op!=="/")return value;offset++;const right=atom(depth);value=checked(op==="*"?value*right:value/right);}
 }
 function sum(depth:number):number{
  let value=product(depth);for(;;){skip();const op=text[offset];if(op!=="+"&&op!=="-")return value;offset++;const right=product(depth);value=checked(op==="+"?value+right:value-right);}
 }
 const result=sum(0);skip();if(offset!==text.length)return invalid();return {expression:text,result:Object.is(result,-0)?0:result};
}