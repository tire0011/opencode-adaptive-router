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

test('configured zeroCostModels is treated as free', () => {
  const models = [
    model('local','free',0,{cost:[]}),          // zero-cost configured
    model('local','known',3),                    // explicit paid price
  ];
  const options = { zeroCostModels: ['local/free'] };
  // The free (zero-cost) model is cheaper than the priced model.
  assert.equal(selectModel(models, options)?.id, 'free');
});

test('zeroCostModels is NOT applied to models with explicit price metadata', () => {
  const models = [
    model('local','listed',2, {cost:[{input:2,output:2}]}), // explicit paid even though configured free
    model('local','trulyFree',0, {cost:[]}),                 // free by config
  ];
  const options = { zeroCostModels: ['local/listed', 'local/trulyFree'] };
  // listed keeps its explicit price (NOT treated as free); trulyFree is free
  // by config and cheaper, so it wins.
  assert.equal(selectModel(models, options)?.id, 'trulyFree');
  // listed keeps its explicit price even when configured free, so it still
  // loses to a cheaper explicitly-priced model.
  const models2 = [model('local','listed',2, {cost:[{input:2,output:2}]}),
                   model('local','priced',1, {cost:[{input:1,output:1}]})];
  assert.equal(selectModel(models2, { zeroCostModels: ['local/listed'] })?.id, 'priced');
});

test('configured zeroCostModels makes an unknown-price model free', () => {
  const models = [
    model('local','unknown',0, {cost:[]}),  // unknown price
    model('local','priced',1),              // explicit paid
  ];
  const options = { zeroCostModels: ['local/unknown'] };
  // Zero-cost applied to the unknown-price model makes it free, so it
  // beats the priced model.
  assert.equal(selectModel(models, options)?.id, 'unknown');
  // Without the config, the unknown-price model is not free and loses.
  assert.equal(selectModel(models, { zeroCostModels: [] })?.id, 'priced');
});

test('explicit paid metadata takes precedence over configured zero-cost', () => {
  const models = [
    model('p','paid',5, {cost:[{input:5,output:5}]}), // explicit paid, but listed free
    model('p','free',0, {cost:[]}),                    // free
    model('p','cheap',1, {cost:[{input:1,output:1}]}), // cheapest explicit
  ];
  const options = { zeroCostModels: ['p/paid'] };
  // paid keeps its explicit cost; cheapest explicit wins.
  assert.equal(selectModel(models, options)?.id, 'cheap');
  // Without config, the zero-config 'free' model has unknown price and is
  // excluded, so the cheapest explicitly-priced model wins.
  assert.equal(selectModel(models, { zeroCostModels: [] })?.id, 'cheap');
});

test('zeroCostModels still respects tool/provider filters', () => {
  // Disabled and tool-less models are excluded even when listed as zero-cost,
  // so the only remaining eligible zero-cost candidate is chosen.
  const models = [
    model('local','good',0,{cost:[]}),
    model('local','disabled',0,{cost:[],enabled:false}),
    model('local','noTools',0,{cost:[],capabilities:{tools:false}}),
  ];
  const options = { zeroCostModels: ['local/good','local/disabled','local/noTools'],
                    currentProvider:'local' };
  assert.equal(selectModel(models, options)?.id, 'good');
  // A health-excluded zero-cost model is not selected.
  const healthModels = [model('local','sick',0), model('local','ok',0)];
  const options2 = { zeroCostModels:['local/sick'], currentProvider:'local',
    transportStats: { 'local/sick': { responses: 5, httpErrors: 4, lastErrorAt: Date.now() } } };
  assert.equal(selectModel(healthModels, options2)?.id, 'ok');
});
