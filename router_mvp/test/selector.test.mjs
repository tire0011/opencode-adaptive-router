import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { selectModel } from '../src/selector.mjs';

const model = (providerID, id, price, extra = {}) => ({
  providerID, id, enabled: true, capabilities: { tools: true },
  cost: [{ input: price, output: price }], limit: { context: 100000 }, ...extra,
});

test('returns undefined with no candidates', () => assert.equal(selectModel([]), undefined));
test('virtual Auto model is never a dispatch target', () => {
  assert.equal(selectModel([model('adaptive-router','auto',0),model('mock','real',1)])?.id,'real');
});
test('selects lowest known cost', () => {
  assert.equal(selectModel([model('p','expensive',5), model('p','cheap',1)])?.id, 'cheap');
});
test('filters unsupported and disabled models', () => {
  assert.equal(selectModel([model('p','cheap',0,{capabilities:{tools:false}}), model('p','ok',2)])?.id,'ok');
});
test('stays on current provider unless explicitly allowed', () => {
  const models = [model('external','cheap',0), model('internal','safe',2)];
  assert.equal(selectModel(models,{currentProvider:'internal'})?.id,'safe');
  assert.equal(selectModel(models,{currentProvider:'internal',crossProvider:true}),undefined);
  assert.equal(selectModel(models,{currentProvider:'internal',crossProvider:true,allowedProviders:['internal','external']})?.id,'cheap');
});
test('exact model allowlist excludes connected but unapproved models', () => {
  const models = [model('anthropic','opus',0),model('local','qwen',3),model('local','new-unapproved',1)];
  const allowedModels = ['local/qwen'];
  assert.equal(selectModel(models,{currentProvider:'local',allowedModels})?.id,'qwen');
  assert.equal(selectModel(models,{currentProvider:'anthropic',allowedModels}),undefined);
  assert.equal(selectModel(models,{currentProvider:'local',crossProvider:true,allowedProviders:['anthropic','local'],allowedModels})?.id,'qwen');
});
test('unknown cost loses to known cost', () => {
  assert.equal(selectModel([model('p','unknown',0,{cost:[]}),model('p','known',2)])?.id,'known');
});
test('does not select a model if no prices are known', () => {
  assert.equal(selectModel([model('p','unknown',0,{cost:[]})]),undefined);
});
test('unpriced models use only an eligible approved configured default', () => {
  const models = [
    model('local','qwen',0,{cost:[]}),
    model('local','deepseek',0,{cost:[]}),
    model('anthropic','opus',0,{cost:[]}),
  ];
  const options = {currentProvider:'local',allowedModels:['local/qwen','local/deepseek'],fallbackModel:{providerID:'local',id:'qwen'}};
  assert.equal(selectModel(models,options)?.id,'qwen');
  assert.equal(selectModel(models,{...options,fallbackModel:{providerID:'anthropic',id:'opus'}}),undefined);
  assert.equal(selectModel(models,{...options,fallbackModel:{providerID:'local',id:'new'}}),undefined);
  assert.equal(selectModel(models.map(m=>({...m,capabilities:{tools:false}})),options),undefined);
});
test('zeroCostModels: a model without price metadata becomes cost 0 and wins', () => {
  const models = [
    model('p','free',0,{cost:[]},{providerID:'p',id:'free'}),
    model('p','paid',1),
  ];
  assert.equal(selectModel(models,{zeroCostModels:['p/free']})?.id,'free');
});
test('zeroCostModels: an unconfigured unknown-price model is not free', () => {
  const free = model('p','free',0,{cost:[]});
  const paid = model('p','paid',1);
  assert.equal(selectModel([free,paid])?.id,'paid');
  assert.equal(selectModel([free]),undefined);
});
test('zeroCostModels: a model with valid price keeps its real price', () => {
  const models = [
    model('p','cheap',0,{cost:[{input:0,output:0}]}),
    model('p','free',0,{cost:[{input:2,output:2}],zeroCost:true}),
  ];
  assert.equal(selectModel(models,{zeroCostModels:['p/free']})?.id,'cheap');
});
test('zeroCostModels: policy exclusion still applies to configured zero-cost models', () => {
  const free = model('p','free',0,{cost:[]});
  assert.equal(selectModel([free],{zeroCostModels:['p/free'],allowedModels:['other/x']}),undefined);
  assert.equal(selectModel([free],{zeroCostModels:['p/free'],currentProvider:'other'}),undefined);
  // Tool-capability denial must live on the MODEL object so the fail-closed
  // filter reads model.capabilities and actually excludes the candidate.
  const denied = model('p','free',0,{cost:[],capabilities:{tools:false}});
  assert.equal(selectModel([denied],{zeroCostModels:['p/free']}),undefined);
});
test('honors context and modality constraints', () => {
  const models = [model('p','text',0), model('p','vision',2,{capabilities:{tools:true,input:['text','image']}})];
  assert.equal(selectModel(models,{requiresImage:true})?.id,'vision');
  assert.equal(selectModel(models,{requiredContext:200000}),undefined);
});

test('price validation rejects NaN/Infinity/negative and non-numbers', () => {
  // NaN / Infinity / negative input or output are not valid prices.
  assert.equal(selectModel([model('p','nan',0,{cost:[{input:Number.NaN,output:1}]})]),undefined);
  assert.equal(selectModel([model('p','inf',0,{cost:[{input:1,output:Number.POSITIVE_INFINITY}]})]),undefined);
  assert.equal(selectModel([model('p','neg',0,{cost:[{input:-1,output:1}]})]),undefined);
  assert.equal(selectModel([model('p','str',0,{cost:[{input:"x",output:1}]})]),undefined);
  assert.equal(selectModel([model('p','obj',0,{cost:[{}]})]),undefined);
  assert.equal(selectModel([model('p','numonly',0,{cost:[{input:1}]})]),undefined);
  // Valid explicit prices still win over unknown-cost peers.
  assert.equal(selectModel([model('p','good',2,{cost:[{input:1,output:1}]}),model('p','nan',0,{cost:[{input:Number.NaN,output:1}]})])?.id, 'good');
});

test('zero-cost only applies when price metadata is absent', () => {
  const free = model('p','free',0,{cost:[]});
  // A listed model with ABSENT price metadata becomes cost 0 and wins via the
  // zero-cost rule; its key sorts after the paid peer on the tie-break.
  assert.equal(selectModel([free,{providerID:"q",id:"zero",enabled:true,capabilities:{tools:true}}],{zeroCostModels:["p/free"]})?.id, 'free');
  // Malformed-but-present metadata stays UNKNOWN/Infinity, never zero.
  const cases = [
    {cost:[{input:Number.NaN,output:1}]},
    {cost:[{input:"x"}]},
    {cost:[{}]},
    {cost:[{input:1}]},
  ];
  // A listed model with a VALID price keeps its real price; a cheaper paid
  // peer still outranks it (valid explicit price wins over the zero-cost config).
  assert.equal(selectModel([model('p','m',2,{cost:[{input:1,output:1}]}), model('p','peer',0,{cost:[{input:0,output:0}]})],{zeroCostModels:["p/m"]})?.id, 'peer');
  for (const meta of cases) {
    const m = model('p','m',0,meta);
    assert.equal(selectModel([m],{zeroCostModels:["p/m"]}),undefined, JSON.stringify(meta));
  }
  // Empty / missing cost array on a listed model still grants zero.
  assert.equal(selectModel([model('p','none',0)],{zeroCostModels:["p/none"]})?.id, 'none');
});

test('zeroCostModels config must be an array of strings', () => {
  const free = model('p','free',0,{cost:[]});
  // Non-array config grants no free status.
  assert.equal(selectModel([free],{zeroCostModels:"p/free"}),undefined);
  assert.equal(selectModel([free],{zeroCostModels:null}),undefined);
  assert.equal(selectModel([free],{zeroCostModels:undefined}),undefined);
  // Array with non-string entries must be filtered, leaving nothing.
  assert.equal(selectModel([free],{zeroCostModels:[123,null,{}]})?.id, undefined);
  // Valid string entry still grants zero.
  assert.equal(selectModel([free],{zeroCostModels:["p/free"]})?.id, 'free');
});
