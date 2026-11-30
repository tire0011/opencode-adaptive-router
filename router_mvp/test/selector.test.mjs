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
test('honors context and modality constraints', () => {
  const models = [model('p','text',0), model('p','vision',2,{capabilities:{tools:true,input:['text','image']}})];
  assert.equal(selectModel(models,{requiresImage:true})?.id,'vision');
  assert.equal(selectModel(models,{requiredContext:200000}),undefined);
});
test('configured zero-cost model with no price becomes free and wins over a small positive price', () => {
  const models = [model('p','no-price',0,{cost:[]}), model('p','tiny',0.0001)];
  const z = model('p','no-price',0,{cost:[]});
  assert.equal(selectModel([z, model('p','tiny',0.0001)], { zeroCostModels: ['p/no-price'] })?.id, 'no-price');
});
test('unconfigured unknown price is not free', () => {
  assert.equal(selectModel([model('p','unknown',0,{cost:[]}), model('p','known',2)])?.id,'known');
  assert.equal(selectModel([model('p','unknown',0,{cost:[]})]),undefined);
});
test('configured model with valid price keeps its real price', () => {
  // A configured zero-cost model with no price loses to a paid model.
  assert.equal(selectModel([model('p','no-price',0,{cost:[]}), model('p','paid',3)], { zeroCostModels: ['p/no-price'] })?.id, 'no-price');
  // A configured zero-cost model that still HAS valid metadata keeps its real (paid) price and loses.
  assert.equal(selectModel([model('p','zero',0,{cost:[]}), model('p','paid',3)], { zeroCostModels: ['p/paid'] })?.id, 'paid');
});
test('zero-cost policy never bypasses filters', () => {
  const cfg = { zeroCostModels: ['p/zero'] };
  // allowedModels exclusion
  assert.equal(selectModel([model('p','zero',0,{cost:[]}), model('p','ok',1)], {...cfg, allowedModels:['p/ok']})?.id,'ok');
  // tool-capability fail-closed
  assert.equal(selectModel([model('p','zero',0,{cost:[],capabilities:{tools:false}})]),undefined);
  // currentProvider restriction
  assert.equal(selectModel([model('external','zero',0,{cost:[]})], {...cfg, currentProvider:'internal'}),undefined);
});
