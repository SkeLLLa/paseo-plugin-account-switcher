import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { Account, AccountState, ReleaseItem, ReleasePlan } from "../shared/contracts";

const fixture=vi.hoisted(()=>{
  let slots:unknown[]=[],index=0;
  return {
    reset(){slots=[];index=0;},render(){index=0;},
    useState<T>(initial:T){const slot=index++;if(!(slot in slots))slots[slot]=initial;return [slots[slot] as T,(next:T)=>{slots[slot]=next;}] as const;},
    rpc:vi.fn(),runs:[] as Promise<unknown>[],plan:undefined as unknown,
  };
});
vi.mock("react",async original=>({...await original<typeof import("react")>(),useState:fixture.useState,useEffect:()=>{}}));
vi.mock("react-native",()=>({View:"View",Text:"Text",TextInput:"TextInput",Pressable:"Pressable"}));
vi.mock("@getpaseo/plugin/client",()=>({useRpc:(contract:{name:string})=>(input:unknown)=>fixture.rpc(contract.name,input)}));
vi.mock("@getpaseo/plugin/client/react-native",()=>({Icon:"Icon",Modal:Object.assign(()=>null,{Content:()=>null})}));
vi.mock("@getpaseo/plugin/client/ui",()=>({SettingsCard:"SettingsCard",SettingsSwitch:"SettingsSwitch",SettingsAction:"SettingsAction"}));
vi.mock("../client/data",()=>({useReleasePlan:()=>({data:fixture.plan,isLoading:false}),useAction:()=>({isPending:false,error:null,run:(action:()=>Promise<unknown>)=>{fixture.runs.push(action());}})}));
const {AccountCard}=await import("../client/account-card");
const {Button,Segmented}=await import("../client/components");

type Node=ReactElement<{children?:unknown;label?:string;disabled?:boolean;onPress?():void}>;
function elements(node:unknown):Node[]{
  if(Array.isArray(node))return node.flatMap(elements);
  if(!node||typeof node!=="object"||!("props" in node))return [];
  const element=node as Node;return [element,...elements(element.props.children)];
}
function button(tree:unknown,label:string){return elements(tree).find(e=>e.type===Button&&(e.props.label===label||e.props.children===label))!;}
function text(tree:unknown){return elements(tree).flatMap(e=>[e.props.children].flat()).filter(c=>typeof c==="string").join(" ");}
const account:Account={id:"work",provider:"claude",source:"managed",label:"Work",email:null,plan:null,authStatus:"ready",createdAt:"2026-11-06",login:null};
function mount(compact=false,source:Account["source"]="managed"){
  const state={defaults:{claude:"work",codex:null},bindings:[]} as unknown as AccountState;
  const props={account:{...account,source},state,snapshot:undefined,checksOff:false,now:Date.now(),theme:{colors:{}},layout:{compact},host:{id:"host"},onChanged:vi.fn(),onStarted:vi.fn(),onResume:vi.fn()};
  const render=()=>{fixture.render();return AccountCard(props as never);};
  return {render,props};
}
beforeEach(()=>{fixture.reset();fixture.rpc.mockReset().mockResolvedValue({});fixture.runs.length=0;fixture.plan=undefined;});

describe("account actions",()=>{
  it.each([false,true])("shows removal directly and requires confirmation with compact=%s",async compact=>{
    const {render,props}=mount(compact);
    button(render(),"Remove Work").props.onPress!();
    expect(text(render())).toContain("Clear this account’s default first.");
    expect(button(render(),"Remove account").props.disabled).toBe(true);
    button(render(),"Clear default").props.onPress!();
    await Promise.all(fixture.runs);
    expect(fixture.rpc).toHaveBeenCalledExactlyOnceWith("accounts.default",{provider:"claude",accountId:null});
    props.state.defaults.claude=null;
    expect(button(render(),"Remove account").props.disabled).toBe(false);
    button(render(),"Cancel").props.onPress!();
    expect(fixture.rpc.mock.calls.some(([name])=>name==="accounts.remove")).toBe(false);
    button(render(),"Remove Work").props.onPress!();
    button(render(),"Remove account").props.onPress!();
    await Promise.all(fixture.runs);
    expect(fixture.rpc).toHaveBeenLastCalledWith("accounts.remove",{accountId:"work"});
  });
  it("explains why a host CLI account cannot be removed",()=>{
    const {render}=mount(false,"system");
    expect(button(render(),"Remove Work")).toBeUndefined();
    button(render(),"Manage Work").props.onPress!();
    expect(text(render())).toContain("it cannot be removed here");
    expect(button(render(),"Remove account")).toBeUndefined();
  });
  it("lets an inaccessible account be checked again without starting browser sign-in",async()=>{
    const {render,props}=mount(false,"system");
    props.account.authStatus="error";
    fixture.rpc.mockResolvedValue({...props.account,authStatus:"ready"});
    button(render(),"Check sign-in").props.onPress!();
    await Promise.all(fixture.runs);
    expect(fixture.rpc).toHaveBeenCalledExactlyOnceWith("auth.check",{accountId:"work"});
    expect(text(render())).toContain("Sign-in confirmed.");
    expect(text(render())).not.toContain("Finish signing in in your browser");
  });
});

describe("releasing the agents that hold the account",()=>{
  const item=(agentId:string,extra:Partial<ReleaseItem>={}):ReleaseItem=>({agentId,title:`Chat ${agentId}`,role:"current",state:"idle",actions:["switch","archive"],reason:null,blocksSignIn:true,...extra});
  const plan=(...agents:ReleaseItem[]):ReleasePlan=>({agents,targets:[{accountId:"system-claude",label:"Current CLI · Claude"},{accountId:"other",label:"Other"}]});
  const CONFIRMATION="Each moved agent reloads on its new account and continues its conversation there. Archived agents stop; if unarchived later they start on the Current CLI sign-in. Running and starting agents are not touched.";
  const pickers=(tree:unknown)=>elements(tree).filter(e=>e.type===Segmented) as unknown as ReactElement<{value:string;options:{value:string;label:string}[];onChange(value:string):void}>[];
  const removable=()=>{const mounted=mount();mounted.props.state.defaults.claude=null;return mounted;};
  it("lists each agent with its state and either an action picker or the reason it cannot be moved",()=>{
    fixture.plan=plan(item("a1"),item("a2",{state:"busy",actions:[],reason:"Running — wait for it to finish."}),item("a3",{role:"pending",actions:["clearPending"],blocksSignIn:false}),item("a4",{state:"archived",actions:[],reason:"Archived — removing the account releases it."}));
    const {render}=removable();
    button(render(),"Remove Work").props.onPress!();
    const tree=render(),shown=text(tree);
    expect(shown).toContain("Chat a1 · Idle");
    expect(shown).toContain("Chat a2 · Running");
    expect(shown).toContain("Running — wait for it to finish.");
    expect(shown).toContain("Chat a3 · Idle · selected for its next turn");
    expect(shown).toContain("Archived — removing the account releases it.");
    const [moved,cleared]=pickers(tree);
    expect(moved.props.options.map(o=>o.label)).toEqual(["Move to Current CLI · Claude","Move to Other","Archive"]);
    expect(moved.props.value).toBe("switch:system-claude");
    expect(cleared.props.options.map(o=>o.label)).toEqual(["Clear selection"]);
    // The running agent has nothing to choose, so the release cannot go ahead, and plain removal is not offered.
    expect(button(tree,"Move agents and remove").props.disabled).toBe(true);
    expect(button(tree,"Remove account")).toBeUndefined();
  });
  it("confirms, releases with the chosen actions, then removes the account once the daemon reports it free",async()=>{
    fixture.plan=plan(item("a1"),item("a2"));
    const {render}=removable();
    button(render(),"Remove Work").props.onPress!();
    pickers(render())[1].props.onChange("archive");
    expect(text(render())).not.toContain(CONFIRMATION);
    button(render(),"Move agents and remove").props.onPress!();
    expect(text(render())).toContain(CONFIRMATION);
    expect(fixture.rpc).not.toHaveBeenCalled();
    fixture.rpc.mockImplementation(async(name:string)=>name==="accounts.release"?{results:[{agentId:"a1",outcome:"released",error:null},{agentId:"a2",outcome:"released",error:null}],released:true}:{});
    button(render(),"Confirm").props.onPress!();
    await Promise.all(fixture.runs);
    expect(fixture.rpc.mock.calls).toEqual([
      ["accounts.release",{accountId:"work",purpose:"remove",agents:[{agentId:"a1",action:"switch",toAccountId:"system-claude"},{agentId:"a2",action:"archive"}]}],
      ["accounts.remove",{accountId:"work"}],
    ]);
  });
  it("shows each outcome and keeps the account when an agent still holds it",async()=>{
    fixture.plan=plan(item("a1"));
    const {render}=removable();
    button(render(),"Remove Work").props.onPress!();
    button(render(),"Move agents and remove").props.onPress!();
    fixture.rpc.mockResolvedValue({results:[{agentId:"a1",outcome:"skipped",error:"Running — wait for it to finish."}],released:false});
    button(render(),"Confirm").props.onPress!();
    await Promise.all(fixture.runs);
    expect(fixture.rpc).toHaveBeenCalledOnce();
    expect(fixture.rpc.mock.calls.some(([name])=>name==="accounts.remove")).toBe(false);
    const shown=text(render());
    expect(shown).toContain("Running — wait for it to finish.");
    expect(shown).toContain("Some agents still use this account, so it was not removed.");
  });
  it("releases only the agents that block sign-in, then starts it",async()=>{
    fixture.plan=plan(item("a1"),item("a2",{role:"pending",actions:["clearPending"],blocksSignIn:false}));
    const {render,props}=removable();
    button(render(),"Manage Work").props.onPress!();
    expect(button(render(),"Sign in")).toBeUndefined();
    button(render(),"Move agents and sign in again").props.onPress!();
    expect(text(render())).toContain(CONFIRMATION);
    const session={id:"login-1",accountId:"work"};
    fixture.rpc.mockImplementation(async(name:string)=>name==="accounts.release"?{results:[{agentId:"a1",outcome:"released",error:null}],released:true}:session);
    button(render(),"Confirm").props.onPress!();
    await Promise.all(fixture.runs);
    expect(fixture.rpc.mock.calls).toEqual([
      ["accounts.release",{accountId:"work",purpose:"signIn",agents:[{agentId:"a1",action:"switch",toAccountId:"system-claude"}]}],
      ["auth.start",{accountId:"work"}],
    ]);
    expect(props.onStarted).toHaveBeenCalledWith(props.account,session);
  });
  it("offers plain removal when only archived agents remain",()=>{
    fixture.plan=plan(item("a1",{state:"archived",actions:[],reason:"Archived"}));
    const {render}=removable();
    button(render(),"Remove Work").props.onPress!();
    expect(button(render(),"Remove account").props.disabled).toBe(false);
    expect(button(render(),"Move agents and remove")).toBeUndefined();
  });
});
