import { describe, expect, it } from 'vitest';
import { modelCharacterCount, parseArgs, parseReference, parseSessions, renderSession } from '../src/session-markdown-cli.ts';

const session = {
  title: '物語',
  messages: [
    { role: 'user', content: '始めて', attachments: [{ name: 'memo.txt', textData: 'secret' }] },
    { role: 'model', content: '旧稿', isCascaded: true, siblingGroupId: 'a', isSelected: true },
    { role: 'model', content: '# 第一章\n\n新稿', isCascaded: true, siblingGroupId: 'a', isSelected: false },
    { role: 'user', content: '続けて' },
    { role: 'model', content: '続き' },
  ],
};

describe('session Markdown CLI', () => {
  it('uses OpenRouter and DeepSeek Flash by default', () => {
    expect(parseArgs(['sessions.json', '--mode', 'novel'])).toMatchObject({
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'deepseek/deepseek-v4.1-flash',
      reasoningEffort: 'medium',
      maxOutputTokens: 65_536,
    });
    expect(parseArgs(['sessions.json', '--mode', 'novel', '--max-output-tokens', '32768']))
      .toMatchObject({ maxOutputTokens: 32_768 });
    expect(() => parseArgs(['sessions.json', '--mode', 'novel', '--max-output-tokens', '0']))
      .toThrow('--max-output-tokens');
  });

  it('uses the last generated answer even if an older answer is selected', () => {
    const [parsed] = parseSessions([session]);
    expect(renderSession(parsed, 'novel')).toBe('# 第一章\n\n新稿\n\n続き\n');
    expect(renderSession(parsed, 'novel')).not.toContain('secret');
    expect(modelCharacterCount(parsed)).toBe(Array.from('# 第一章\n\n新稿').length + 2);
  });

  it('accepts repeated reference files with verification', () => {
    const args = ['sessions.json', '--mode', 'novel'];
    const references = ['--reference', 'lorebook.json', '--reference', '設定 メモ.md'];
    expect(parseArgs([...args, '--verify', ...references])?.references).toEqual(['lorebook.json', '設定 メモ.md']);
    expect(() => parseArgs([...args, ...references])).toThrow('--reference には --verify が必要');
    expect(() => parseArgs([...args, '--reference', '--verify'])).toThrow('資料のパス');
  });

  it('uses the settings from each exported Lorebook and accepts plain text', () => {
    const character = { id: 'aya', name: '綾', aliases: ['あや'], core: '綾は左利き。' };
    const lorebooks = ['本編', '外伝'].map(name => ({ sourceText: '草稿',
      lorebook: { name, schemaVersion: 3, storyCore: '舞台設定', characters: [character],
        addressing: { instruction: '人物別の呼称' }, conditionalMemories: [{ text: '条件付きの記憶' }] } }));
    const refs = parseReference(JSON.stringify({ format: 'GeminiPWA Lorebook', lorebooks }), 'books.json');
    expect(refs.map(ref => ref.name)).toEqual(['books.json（Lorebook 1「本編」）', 'books.json（Lorebook 2「外伝」）']);
    expect(JSON.parse(refs[0].text)).toEqual({ storyCore: '舞台設定', characters: [character],
      addressing: { instruction: '人物別の呼称' }, conditionalMemories: [{ text: '条件付きの記憶' }] });
    expect(refs[0].characterIndex).toEqual([{ id: 'aya', name: '綾', aliases: ['あや'] }]);
    expect(parseReference('綾は左利き。', 'memo.md')).toEqual([{ name: 'memo.md', text: '綾は左利き。' }]);
  });

  it('writes the visible user and model turns as a chat', () => {
    const [parsed] = parseSessions(session);
    expect(renderSession(parsed, 'chat')).toBe(
      '## ユーザー\n\n始めて\n\n## LLM\n\n# 第一章\n\n新稿\n\n## ユーザー\n\n続けて\n\n## LLM\n\n続き\n',
    );
  });

  it('rejects invalid exported message data', () => {
    expect(() => parseSessions([{ title: 'bad', messages: [{ role: 'model', content: null }] }]))
      .toThrow('メッセージ形式が不正');
  });
});
