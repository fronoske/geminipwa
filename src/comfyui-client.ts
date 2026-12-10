// Bundled into the generated index.html from this TypeScript source.
type ComfyNode = { class_type: string; inputs: Record<string, unknown> };
type ComfyWorkflow = Record<string, ComfyNode>;
type ComfyImage = { filename: string; subfolder: string; type: string };
type ComfyUiSettings = {
    enabled: boolean;
    useStorySummary: boolean;
    host: string;
    port: string;
    https: boolean;
    devProxy: boolean;
    model: string;
    steps: string;
    cfg: string;
    sampler: string;
    width: string;
    height: string;
    batchSize: string;
    batchCount: string;
    positive: string;
    negative: string;
    referenceImage: string;
};

const COMFYUI_DEFAULTS: ComfyUiSettings = {
    enabled: false, useStorySummary: true, host: '127.0.0.1', port: '8188', https: false, devProxy: false,
    model: 'hassakuAnimaV1_3.safetensors', steps: '5', cfg: '3.5', sampler: 'er_sde',
    width: '832', height: '1216', batchSize: '4', batchCount: '2',
    positive: 'masterpiece, best quality, score_7',
    negative: 'worst quality, low quality, score_1, score_2, score_3, blurry, jpeg artifacts',
    referenceImage: '',
};

function comfyObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function normalizeComfyUiSettings(value: unknown): ComfyUiSettings {
    if (!comfyObject(value)) return { ...COMFYUI_DEFAULTS };
    const saved = Object.fromEntries(Object.entries(COMFYUI_DEFAULTS).flatMap(([key, defaultValue]) =>
        typeof value[key] === typeof defaultValue ? [[key, value[key]]] : []));
    const config: ComfyUiSettings = { ...COMFYUI_DEFAULTS, ...saved };
    // Retain settings from builds that stored a user-supplied test workflow.
    if (comfyObject(value.workflow)) {
        if (!Object.hasOwn(saved, 'enabled')) config.enabled = true;
        if (!Object.hasOwn(saved, 'referenceImage')) {
            for (const node of Object.values(value.workflow)) {
                if (!comfyObject(node) || node.class_type !== 'AnimaRefAdapter' || !comfyObject(node.inputs)) continue;
                const imageLink = node.inputs.image;
                if (!Array.isArray(imageLink) || typeof imageLink[0] !== 'string') continue;
                const imageNode = value.workflow[imageLink[0]];
                if (comfyObject(imageNode) && imageNode.class_type === 'LoadImage'
                    && comfyObject(imageNode.inputs) && typeof imageNode.inputs.image === 'string') {
                    config.referenceImage = imageNode.inputs.image;
                    break;
                }
            }
        }
    }
    return config;
}

type ComfyScenePrompt = { positive: string; negative: string; description?: string };
type ComfyPromptResponse = { text: string; finishReason?: string | null };

function parseComfyScenePrompt(text: string): ComfyScenePrompt {
    const content = text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
    const parsed: unknown = JSON.parse(content);
    if (!comfyObject(parsed) || typeof parsed.positive !== 'string' || !parsed.positive.trim()) {
        throw new SyntaxError('Positive Prompt のない応答です。');
    }
    return {
        positive: parsed.positive,
        negative: typeof parsed.negative === 'string' ? parsed.negative : '',
        description: typeof parsed.description === 'string' ? parsed.description : undefined,
    };
}

async function requestComfyScenePrompt(
    instruction: string,
    ask: (instruction: string) => Promise<ComfyPromptResponse>,
    onRetry: () => void,
): Promise<ComfyScenePrompt> {
    async function readPrompt(system: string) {
        const response = await ask(system);
        const finishReason = response.finishReason?.trim().toLowerCase().replace(/[\s-]+/g, '_') ?? '';
        if (['max_tokens', 'max_token', 'max_output_tokens', 'length', 'token_limit'].includes(finishReason)) {
            throw new SyntaxError('LLM の出力が途中で終了しました。');
        }
        return parseComfyScenePrompt(response.text);
    }

    try {
        return await readPrompt(instruction);
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
    }

    onRetry();
    try {
        return await readPrompt(instruction
            + ' 前回は JSON を読み取れませんでした。必要な描写を優先して表現を短くまとめ、すべての値を閉じた JSON オブジェクトを1個だけ返してください。description は1文で、説明文や Markdown は不要です。');
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new Error('LLM から画像用プロンプトを読み取れませんでした。指示を短くするか、別の LLM を選んで再試行してください。');
    }
}

function appendComfyScenePrompt(base: string, scene: string): string {
    const additions = scene.trim();
    if (!additions) return base;
    return base.trim() ? `${base}, ${additions}` : additions;
}

function comfyNumber(value: string, label: string, minimum: number, integer = true) {
    const number = Number(value);
    if (!value.trim() || !Number.isFinite(number) || number < minimum || (integer && !Number.isSafeInteger(number))) {
        throw new Error(`${label} の値を確認してください。`);
    }
    return number;
}

function comfyOrigin(settings: ComfyUiSettings): string {
    const host = settings.host.trim();
    const port = comfyNumber(settings.port, 'ポート番号', 1);
    if (!host || /[\s/\\?@#%]/u.test(host) || port > 65535
        || (host.includes(':') && !/^\[[\da-f:.]+\]$/iu.test(host))) {
        throw new Error('ComfyUI のアドレスとポート番号を確認してください。');
    }
    return new URL(`${settings.https ? 'https' : 'http'}://${host}:${port}`).origin;
}

function buildComfyPrompt(settings: ComfyUiSettings, scene = { positive: '', negative: '' }) {
    const model = settings.model.trim();
    const samplerName = settings.sampler.trim();
    if (!model || !samplerName) throw new Error('モデル名とサンプラーを確認してください。');

    const referenceImage = settings.referenceImage.trim();
    if (referenceImage && (referenceImage.startsWith('/') || /[\\:\[\]]|(?:^|\/)\.\.(?:\/|$)/u.test(referenceImage))) {
        throw new Error('参照画像は ComfyUI の input フォルダ内の相対パスを指定してください。');
    }
    const sampler: ComfyNode = {
        class_type: 'KSampler',
        inputs: {
            seed: 0,
            steps: comfyNumber(settings.steps, 'ステップ数', 1),
            cfg: comfyNumber(settings.cfg, 'CFG', 0, false),
            sampler_name: samplerName,
            scheduler: 'simple',
            denoise: 1,
            model: [referenceImage ? '13' : '4', 0],
            positive: ['6', 0],
            negative: ['7', 0],
            latent_image: ['5', 0],
        },
    };
    const graph: ComfyWorkflow = {
        '3': sampler,
        '4': { class_type: 'UNETLoader', inputs: { unet_name: model, weight_dtype: 'default' } },
        '5': { class_type: 'EmptyLatentImage', inputs: {
            width: comfyNumber(settings.width, '幅', 1),
            height: comfyNumber(settings.height, '高さ', 1),
            batch_size: comfyNumber(settings.batchSize, 'バッチサイズ', 1),
        } },
        '6': { class_type: 'CLIPTextEncode', inputs: { clip: ['10', 0], text: appendComfyScenePrompt(settings.positive, scene.positive) } },
        '7': { class_type: 'CLIPTextEncode', inputs: { clip: ['10', 0], text: appendComfyScenePrompt(settings.negative, scene.negative) } },
        '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['11', 0] } },
        '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'GeminiPWA', images: ['8', 0] } },
        '10': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_06b_base.safetensors', type: 'cosmos', device: 'default' } },
        '11': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
    };
    if (referenceImage) {
        graph['12'] = { class_type: 'LoadImage', inputs: { image: referenceImage } };
        graph['13'] = { class_type: 'AnimaRefAdapter', inputs: {
            model: ['4', 0], vae: ['11', 0], image: ['12', 0],
            lora_name: 'anima_ref_adapter_v2_r64.safetensors', ref_guidance: 3, correction: 'apg', strength: 0.85, ref_end: 0.7,
        } };
    }
    return { graph, sampler, outputIds: ['9'] };
}

function comfyProgressSocketUrl(base: string): URL | undefined {
    const url = new URL(base + '/ws', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    // An allowed mixed WebSocket can change the security UI of an installed Android PWA.
    const installedAndroid = /Android/i.test(navigator.userAgent)
        && matchMedia('(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)').matches;
    if (location.protocol === 'https:' && url.protocol === 'ws:' && installedAndroid) return;
    return url;
}

class ComfyUiClient {
    constructor(private base: string, private signal: AbortSignal) {}

    private async request(path: string, body?: unknown) {
        const response = await fetch(this.base + path, {
            redirect: 'error',
            cache: 'no-store',
            signal: AbortSignal.any([this.signal, AbortSignal.timeout(30_000)]),
            ...(body === undefined ? {} : {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            }),
        });
        if (!response.ok) {
            const data = await response.json().catch(() => null);
            const message = data?.error?.message ?? data?.message;
            const nodeError = Object.values(data?.node_errors ?? {}).flatMap((node: unknown) => {
                if (!comfyObject(node) || !Array.isArray(node.errors)) return [];
                return node.errors.flatMap(problem => typeof problem?.message === 'string'
                    ? [problem.details || problem.message] : []);
            })[0];
            const details = [message, nodeError].filter(value => typeof value === 'string').join(' ');
            throw new Error(`ComfyUI が HTTP ${response.status} を返しました。${details ? ' ' + details : ''}`);
        }
        return response;
    }

    private async requestJson(path: string, body?: unknown) {
        const response = await this.request(path, body);
        try {
            return await response.json();
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            throw new Error('ComfyUI の応答を JSON として読み取れませんでした。');
        }
    }

    async checkConnection() {
        const data = await this.requestJson('/system_stats');
        if (!comfyObject(data?.system)) throw new Error('ComfyUI の応答を確認できませんでした。');
    }

    async generate(
        graph: ComfyWorkflow,
        outputIds: string[],
        onStatus?: (message: string, progress?: [number, number]) => void,
    ): Promise<ComfyImage[]> {
        const clientId = crypto.randomUUID();
        let socket: WebSocket | undefined;
        let id: string | undefined;
        let receivedExecution = false;
        if (onStatus) {
            try {
                const url = comfyProgressSocketUrl(this.base);
                if (url) {
                    url.searchParams.set('clientId', clientId);
                    socket = new WebSocket(url);
                }
                socket?.addEventListener('message', event => {
                    if (typeof event.data !== 'string') return;
                    let message;
                    try { message = JSON.parse(event.data); } catch { return; }
                    const data = message?.data;
                    if (!comfyObject(data) || (id && data.prompt_id && data.prompt_id !== id)) return;
                    if (message.type === 'progress' && typeof data.value === 'number'
                        && typeof data.max === 'number' && data.max > 0 && data.value >= 0 && data.value <= data.max) {
                        receivedExecution = true;
                        onStatus(`画像を生成しています（ステップ ${data.value} / ${data.max}）`, [data.value, data.max]);
                    } else if (message.type === 'execution_start') {
                        receivedExecution = true;
                        onStatus('ComfyUI が実行を開始しました…');
                    } else if (message.type === 'executing' && data.node === '8') {
                        receivedExecution = true;
                        onStatus('生成結果を画像に変換しています…');
                    } else if (message.type === 'executing' && data.node === null) {
                        receivedExecution = true;
                        onStatus('ComfyUI の実行が完了しました。画像情報を確認しています…');
                    }
                });
            } catch {
                // The HTTP history still reports completion if WebSocket access is unavailable.
            }
        }
        try {
            const queued = await this.requestJson('/prompt', { prompt: graph, client_id: clientId });
            if (typeof queued?.prompt_id !== 'string' || !queued.prompt_id) {
                throw new Error('ComfyUI がジョブ ID を返しませんでした。');
            }
            id = queued.prompt_id;
            if (!receivedExecution) onStatus?.('キューに登録しました。ComfyUI の実行結果を待っています…');
            return await this.waitForImages(queued.prompt_id, outputIds);
        } finally {
            socket?.close();
        }
    }

    private async waitForImages(id: string, outputIds: string[]): Promise<ComfyImage[]> {
        const jobSignal = AbortSignal.any([this.signal, AbortSignal.timeout(20 * 60_000)]);
        const historyPath = `/history/${encodeURIComponent(id)}`;
        while (!jobSignal.aborted) {
            const history = await this.requestJson(historyPath);
            const job = history[id];
            if (job?.status?.status_str === 'error') {
                const details = job.status.messages?.find((entry: unknown[]) => entry[0] === 'execution_error')?.[1];
                throw new Error(details?.exception_message || `ComfyUI で生成に失敗しました（ジョブ ${id}）。`);
            }
            if (job?.status?.completed) {
                return outputIds.flatMap(nodeId => (job.outputs?.[nodeId]?.images ?? []).filter((image: unknown) =>
                    comfyObject(image) && typeof image.filename === 'string'
                    && typeof image.subfolder === 'string' && ['output', 'temp'].includes(String(image.type))));
            }
            // The queue belongs to ComfyUI. Cancelling here only stops waiting in the browser.
            await new Promise<void>((resolve, reject) => {
                function interrupt() {
                    clearTimeout(timer);
                    reject(jobSignal.reason);
                }
                const timer = setTimeout(() => {
                    jobSignal.removeEventListener('abort', interrupt);
                    resolve();
                }, 1_500);
                jobSignal.addEventListener('abort', interrupt, { once: true });
                if (jobSignal.aborted) interrupt();
            });
        }
        throw jobSignal.reason;
    }

    async image(image: ComfyImage): Promise<Blob> {
        const { filename, subfolder, type } = image;
        const params = new URLSearchParams({ filename, subfolder, type });
        const blob = await (await this.request(`/view?${params}`)).blob();
        if (!/^image\/(png|jpeg|webp|gif|avif)$/i.test(blob.type)) {
            throw new Error('ComfyUI から表示可能な画像を取得できませんでした。');
        }
        return blob;
    }
}

type ComfySavedImage = { id: string; dataUrl: string };

function normalizeComfySavedImages(value: unknown): ComfySavedImage[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap(image =>
        comfyObject(image) && typeof image.id === 'string' && image.id
        && typeof image.dataUrl === 'string' && /^data:image\/(png|jpeg|webp|gif|avif);base64,/i.test(image.dataUrl)
            ? [{ id: image.id, dataUrl: image.dataUrl }] : []);
}

type ComfySceneMessage = {
    role: string;
    content: string;
    siblingGroupId?: string;
    isCascaded?: boolean;
    isSelected?: boolean;
};

function comfyLorebookMessages(messages: ComfySceneMessage[], target: ComfySceneMessage | undefined, scanMessageCount: number) {
    if (scanMessageCount <= 1) return [];
    const preceding = target ? messages.slice(0, messages.indexOf(target)) : messages;
    return preceding
        .filter(message => message.role === 'user' || (message.role === 'model'
            && (!message.isCascaded || message.isSelected)
            && (!target?.siblingGroupId || message.siblingGroupId !== target.siblingGroupId)))
        .slice(1 - scanMessageCount)
        .map(message => ({ role: message.role, content: lorebookUtils.messageText(message) }));
}

function comfyStoryParts(messages: ComfySceneMessage[]): string[] {
    const latestByGroup = new Map<string, number>();
    messages.forEach((message, index) => {
        if (message.role === 'model' && message.siblingGroupId) latestByGroup.set(message.siblingGroupId, index);
    });
    return messages.flatMap((message, index) => {
        if (message.role !== 'model' || (message.siblingGroupId && latestByGroup.get(message.siblingGroupId) !== index)) {
            return [];
        }
        return message.content?.trim() ? [message.content.trim()] : [];
    });
}
