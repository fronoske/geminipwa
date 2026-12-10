import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function runtime() {
  const source = readFileSync(new URL('../.build/runtime/comfyui-client.js', import.meta.url), 'utf8');
  const sandbox = vm.createContext({ structuredClone, URL });
  vm.runInContext(source, sandbox);
  return sandbox;
}

describe('ComfyUI workflow integration', () => {
  it('retrieves conditional memories for the depicted answer without using alternate or later answers', () => {
    const context = runtime();
    vm.runInContext(readFileSync(new URL('../.build/runtime/lorebook.js', import.meta.url), 'utf8'), context);
    const memories = vm.runInContext(`
      (() => {
        const lorebook = {
          id: 'uniform-test',
          characters: [{ id: 'aki', name: '秋', aliases: ['秋'], core: '高校生' }],
          conditionalMemories: [
            { anyCharacters: ['aki'], keywords: ['制服'], content: '紺のブレザーに銀ボタン' },
            { keywords: ['私服'], content: '白いパーカー' },
            { keywords: ['体育着'], content: '赤いジャージ' },
          ],
          retrieval: { scanMessageCount: 4, maxCharacterCores: 4, maxConditionalMemories: 4, maxDynamicCharacters: 500 },
        };
        globalThis.state = { lorebookRecords: [{ lorebook }] };
        const target = { role: 'model', content: '秋が教室に入る。', siblingGroupId: 'group' };
        const messages = [
          { role: 'user', content: '制服姿で登校する。' },
          { role: 'model', content: '私服で登校した。', siblingGroupId: 'group', isCascaded: true, isSelected: true },
          target,
          { role: 'model', content: '体育着に着替えた。' },
        ];
        const preceding = comfyLorebookMessages(messages, target, lorebook.retrieval.scanMessageCount);
        return lorebookUtils.selectContext(lorebook.id, [...preceding, target]).memories.map(memory => memory.content);
      })()
    `, context);
    expect(memories).toEqual(['紺のブレザーに銀ボタン']);
  });

  it('builds the internal workflow without uploaded data and preserves configured prompts', () => {
    const context = runtime();
    const { manual, scene, outputs } = vm.runInContext(`
      (() => {
        const config = {
          ...normalizeComfyUiSettings({}), model: 'chosen.safetensors',
          positive: '  first line\\r\\nsecond line  ', negative: '',
        };
        const manual = buildComfyPrompt(config);
        const scene = buildComfyPrompt(config, { positive: 'rainy town', negative: 'crowds' });
        return { manual: manual.graph, scene: scene.graph, outputs: manual.outputIds };
      })()
    `, context);
    expect(manual['3'].inputs).toMatchObject({ steps: 5, cfg: 3.5, sampler_name: 'er_sde', model: ['4', 0] });
    expect(manual['4'].inputs.unet_name).toBe('chosen.safetensors');
    expect(manual['5'].inputs).toEqual({ width: 832, height: 1216, batch_size: 4 });
    expect(manual['6'].inputs.text).toBe('  first line\r\nsecond line  ');
    expect(manual['7'].inputs.text).toBe('');
    expect(scene['6'].inputs.text).toBe(manual['6'].inputs.text + ', rainy town');
    expect(scene['7'].inputs.text).toBe('crowds');
    expect(manual['13']).toBeUndefined();
    expect(outputs).toEqual(['9']);
  });

  it('migrates saved generation settings and an optional server-side reference without reusing the imported workflow', () => {
    const context = runtime();
    const { config, graph, explicitlyDisabled } = vm.runInContext(`
      (() => {
        const legacy = {
          model: 'saved.safetensors', positive: 'saved prompt',
          workflowName: 'private.json',
          workflow: {
            loader: { class_type: 'LoadImage', inputs: { image: 'refs/character.png' } },
            custom: { class_type: 'AnimaRefAdapter', inputs: { image: ['loader', 0] } },
          },
        };
        const config = normalizeComfyUiSettings(legacy);
        const explicitlyDisabled = normalizeComfyUiSettings({
          ...legacy, enabled: false, referenceImage: '',
        });
        return { config, graph: buildComfyPrompt(config).graph, explicitlyDisabled };
      })()
    `, context);
    expect(config).toMatchObject({
      enabled: true, model: 'saved.safetensors', positive: 'saved prompt', referenceImage: 'refs/character.png',
    });
    expect(config).not.toHaveProperty('workflow');
    expect(config).not.toHaveProperty('workflowName');
    expect(graph['3'].inputs.model).toEqual(['13', 0]);
    expect(graph['12'].inputs.image).toBe('refs/character.png');
    expect(graph['13'].inputs.image).toEqual(['12', 0]);
    expect(explicitlyDisabled).toMatchObject({ enabled: false, referenceImage: '' });
  });

  it.each(['stop', 'MAX_TOKENS'])('requests a complete prompt again after a cut-off response (%s)', async finishReason => {
    const context = runtime();
    const system = '画像用プロンプトを返す';
    const onRetry = vi.fn();
    const ask = vi.fn()
      .mockResolvedValueOnce({ text: '{"positive":"a cut off line', finishReason })
      .mockResolvedValueOnce({ text: '```json\n{"positive":"rainy station","negative":"crowds","description":"At dusk"}\n```' });
    const request = vm.runInContext('requestComfyScenePrompt', context);
    await expect(request(system, ask, onRetry)).resolves.toEqual({
      positive: 'rainy station', negative: 'crowds', description: 'At dusk',
    });
    expect(onRetry).toHaveBeenCalledOnce();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[1][0]).toContain('すべての値を閉じた JSON');
  });

  it('reports two malformed replies without retrying unrelated failures', async () => {
    const context = runtime();
    const request = vm.runInContext('requestComfyScenePrompt', context);
    const invalid = vi.fn().mockResolvedValue({ text: '{"positive":"cut-off' });
    const onRetry = vi.fn();
    await expect(request('prompt', invalid, onRetry)).rejects.toThrow('画像用プロンプトを読み取れませんでした');
    expect(invalid).toHaveBeenCalledTimes(2);

    const cancelled = vi.fn().mockRejectedValue(new Error('cancelled'));
    await expect(request('prompt', cancelled, onRetry)).rejects.toThrow('cancelled');
    expect(cancelled).toHaveBeenCalledOnce();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('accepts only embedded raster images for restored chat illustrations', () => {
    const context = runtime();
    expect(vm.runInContext(`normalizeComfySavedImages([
      { id: 'saved', dataUrl: 'data:image/png;base64,AA==' },
      { id: 'external', dataUrl: 'http://example.com/image.png' },
      { id: 'svg', dataUrl: 'data:image/svg+xml;base64,AA==' },
    ])`, context)).toEqual([{ id: 'saved', dataUrl: 'data:image/png;base64,AA==' }]);
  });

  it('defaults to using the story summary while preserving an explicit opt-out', () => {
    const context = runtime();
    expect(vm.runInContext('normalizeComfyUiSettings({}).useStorySummary', context)).toBe(true);
    expect(vm.runInContext('normalizeComfyUiSettings({ useStorySummary: false }).useStorySummary', context)).toBe(false);
  });

  it('avoids a mixed progress socket in Android app mode while preserving other transports', () => {
    const context = runtime();
    Object.assign(context, {
      location: { href: 'https://example.com/geminipwa/', protocol: 'https:' },
      navigator: { userAgent: 'Chrome Android' },
      matchMedia: (query: string) => ({ matches: query.includes('display-mode: standalone') }),
    });
    expect(vm.runInContext("comfyProgressSocketUrl('http://192.168.1.66:8188')", context)).toBeUndefined();
    expect(vm.runInContext("comfyProgressSocketUrl('https://comfy.example.com').href", context))
      .toBe('wss://comfy.example.com/ws');
    context.matchMedia = () => ({ matches: false });
    expect(vm.runInContext("comfyProgressSocketUrl('http://192.168.1.66:8188').href", context))
      .toBe('ws://192.168.1.66:8188/ws');
    context.location = { href: 'http://localhost:5173/', protocol: 'http:' };
    expect(vm.runInContext("comfyProgressSocketUrl('/__comfyui').href", context))
      .toBe('ws://localhost:5173/__comfyui/ws');
  });

  it('keeps the last response from each retry group even when an older response is selected', () => {
    const context = runtime();
    expect(vm.runInContext(`comfyStoryParts([
      { role: 'user', content: 'prompt' },
      { role: 'model', siblingGroupId: 'a', content: 'old', isSelected: true },
      { role: 'model', siblingGroupId: 'a', content: 'last', isSelected: false },
      { role: 'user', content: 'prompt' },
      { role: 'model', siblingGroupId: 'b', content: 'new turn' },
      { role: 'model', content: 'legacy' },
      { role: 'error', content: 'error' },
    ])`, context)).toEqual(['last', 'new turn', 'legacy']);
  });

  it('rejects addresses with embedded credentials and reference paths outside input', () => {
    const context = runtime();
    expect(() => vm.runInContext(`buildComfyPrompt({ ...COMFYUI_DEFAULTS, referenceImage: '../ref.png' })`, context)).toThrow('相対パス');
    expect(() => vm.runInContext("comfyOrigin({ ...COMFYUI_DEFAULTS, host: 'name@example.com/path' })", context)).toThrow('アドレス');
    expect(vm.runInContext("comfyOrigin({ ...COMFYUI_DEFAULTS, host: '[::1]' })", context)).toBe('http://[::1]:8188');
  });
});

describe('ComfyUI service worker transport', () => {
  it('leaves no-store LAN requests in the permission-granted page', () => {
    const listeners = new Map<string, (event: unknown) => void>();
    const context = vm.createContext({
      self: { addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener) },
    });
    const source = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
    vm.runInContext(source, context);
    const respondWith = vi.fn();
    const handleFetch = listeners.get('fetch');
    expect(handleFetch).toBeTypeOf('function');
    handleFetch?.({
      request: { url: 'http://192.168.1.66:8188/system_stats', cache: 'no-store' }, respondWith,
    });
    expect(respondWith).not.toHaveBeenCalled();
  });
});
