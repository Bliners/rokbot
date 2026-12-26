import type { HostDatabase } from '../storage/db.js';
import { resolveActiveProviderCredentials } from '../kernel/router.js';
import type {
  ExternalAdminMediaResolver,
  MediaFileConfig,
  MediaModelConfig,
  MediaProviderConfig,
  SpeechFileConfig,
  VoiceCandidateConfig,
  VoiceFileConfig,
  WebProviderConfig,
  WebServicesFileConfig,
} from './external-services.js';

export const MEDIA_SECTION_KEYS = ['realtimeVoice', 'stt', 'tts', 'imageGen', 'videoGen', 'webSearch'] as const;
export type MediaSectionKey = (typeof MEDIA_SECTION_KEYS)[number];

export const DEFAULT_MEDIA_CONFIG: Record<MediaSectionKey, Record<string, unknown>> = {
  realtimeVoice: {
    enabled: true,
    provider: 'openai',
    url: '',
    baseUrl: '',
    endpoint: '',
    apiKey: '',
    model: 'gpt-4o-realtime-preview',
    voice: 'alloy',
  },
  stt: {
    enabled: true,
    provider: 'host-native',
    baseUrl: '',
    endpoint: '',
    apiKey: '',
    model: 'whisper-1',
    language: 'auto',
  },
  tts: {
    enabled: true,
    provider: 'host-native',
    baseUrl: '',
    endpoint: '',
    apiKey: '',
    model: 'tts-1',
    voice: 'alloy',
    speed: 1.0,
  },
  imageGen: {
    enabled: true,
    provider: 'demo',
    baseUrl: '',
    endpoint: '',
    apiKey: '',
    model: 'gpt-image-1',
    size: '1024x1024',
  },
  videoGen: {
    enabled: false,
    provider: 'openrouter',
    baseUrl: '',
    endpoint: '',
    apiKey: '',
    model: 'bytedance/seedance-2.6-flash',
    resolution: '720p',
    aspectRatio: '16:9',
    duration: 5,
    generateAudio: true,
  },
  webSearch: {
    enabled: true,
    provider: 'duckduckgo',
    baseUrl: '',
    endpoint: '',
    apiKey: '',
    maxResults: 5,
  },
};

export const SUPPORTED_WEB_SEARCH_ADAPTERS = new Set([
  'deepseek-tools',
  'responses-search',
  'tavily',
  'brave',
  'serper',
  'duckduckgo',
  'exa',
  'http-json',
  'anthropic-tools',
]);

export function detectMediaProviderKind(
  baseUrl: string,
  oauthProviderId?: string,
  providerId?: string,
): string {
  const base = (baseUrl || '').toLowerCase();
  const oid = (oauthProviderId || '').toLowerCase();
  const pid = (providerId || '').toLowerCase();
  if (oid === 'openai-codex' || base.includes('chatgpt.com/backend-api/codex')) return 'openai-codex';
  if (base.includes('openrouter.ai') || pid.includes('openrouter')) return 'openrouter';
  if (base.includes('fish.audio') || pid.includes('fish-audio') || pid.includes('fishaudio')) return 'fish';
  if (base.includes('elevenlabs.io') || pid.includes('elevenlabs')) return 'elevenlabs';
  if (base.includes('deepgram.com') || pid.includes('deepgram')) return 'deepgram';
  if (base.includes('fal.run') || base.includes('fal.ai') || pid.includes('fal-ai')) return 'fal';
  if (base.includes('replicate.com') || pid.includes('replicate')) return 'replicate';
  if (base.includes('groq.com') || pid.includes('groq')) return 'groq';
  return 'openai';
}

export function getOriginOrCleanBase(cleanBase: string): string {
  try {
    return new URL(cleanBase).origin;
  } catch {
    return cleanBase.replace(/\/v1$/i, '');
  }
}

export function deriveMediaEndpointForProvider(
  kind: MediaSectionKey,
  providerKind: string,
  cleanBase: string,
): { baseUrl: string; endpoint: string; url?: string } {
  const origin = getOriginOrCleanBase(cleanBase);
  if (kind === 'tts') {
    if (/\/(tts|audio\/speech|text-to-speech)$/i.test(cleanBase)) {
      return { baseUrl: cleanBase, endpoint: cleanBase };
    }
    if (providerKind === 'fish') return { baseUrl: cleanBase, endpoint: `${origin}/v1/tts` };
    if (providerKind === 'elevenlabs') return { baseUrl: cleanBase, endpoint: `${cleanBase}/text-to-speech` };
    return { baseUrl: cleanBase, endpoint: `${cleanBase}/audio/speech` };
  }
  if (kind === 'stt') {
    if (/\/(transcriptions|asr|listen|transcribe)$/i.test(cleanBase)) {
      return { baseUrl: cleanBase, endpoint: cleanBase };
    }
    if (providerKind === 'fish') return { baseUrl: cleanBase, endpoint: `${origin}/v1/asr` };
    if (providerKind === 'openai-codex') {
      return { baseUrl: cleanBase, endpoint: 'https://chatgpt.com/backend-api/transcribe' };
    }
    if (providerKind === 'deepgram') return { baseUrl: cleanBase, endpoint: `${cleanBase}/listen` };
    return { baseUrl: cleanBase, endpoint: `${cleanBase}/audio/transcriptions` };
  }
  if (kind === 'imageGen') {
    if (/\/(images\/generations|responses|chat\/completions)$/i.test(cleanBase)) {
      return { baseUrl: cleanBase, endpoint: cleanBase };
    }
    if (providerKind === 'openrouter') return { baseUrl: cleanBase, endpoint: `${cleanBase}/chat/completions` };
    if (providerKind === 'openai-codex') return { baseUrl: cleanBase, endpoint: `${cleanBase}/responses` };
    if (providerKind === 'fal') return { baseUrl: cleanBase, endpoint: cleanBase };
    return { baseUrl: cleanBase, endpoint: `${cleanBase}/images/generations` };
  }
  if (kind === 'videoGen') {
    if (/\/videos$/i.test(cleanBase)) {
      return { baseUrl: cleanBase, endpoint: cleanBase };
    }
    return { baseUrl: cleanBase, endpoint: `${cleanBase}/videos` };
  }
  if (kind === 'realtimeVoice') {
    const wsBase = cleanBase.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
    const wsUrl = wsBase.endsWith('/realtime') ? wsBase : `${wsBase}/realtime`;
    return { baseUrl: wsUrl, endpoint: wsUrl, url: wsUrl };
  }
  return { baseUrl: cleanBase, endpoint: cleanBase };
}

export function normalizeMediaConfig(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of MEDIA_SECTION_KEYS) {
    const incoming = raw[key] && typeof raw[key] === 'object' && !Array.isArray(raw[key])
      ? (raw[key] as Record<string, unknown>)
      : {};
    out[key] = { ...DEFAULT_MEDIA_CONFIG[key], ...incoming };
  }
  if (typeof raw.updatedAtMs === 'number') {
    out.updatedAtMs = raw.updatedAtMs;
  }
  return out;
}

export function mergeMediaSection(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...existing };
  for (const [k, v] of Object.entries(incoming)) {
    if (k === 'apiKey' || k === 'hasApiKey' || k === 'clearApiKey') continue;
    next[k] = v;
  }
  if (incoming.clearApiKey === true) {
    next.apiKey = '';
  } else if (typeof incoming.apiKey === 'string') {
    const trimmed = incoming.apiKey.trim();
    if (trimmed && trimmed !== '••••••••') {
      next.apiKey = trimmed;
    }
  }
  return next;
}

export function redactMediaConfig(stored: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of MEDIA_SECTION_KEYS) {
    const secRaw = stored[key] && typeof stored[key] === 'object' && !Array.isArray(stored[key])
      ? (stored[key] as Record<string, unknown>)
      : {};
    const rawKey = typeof secRaw.apiKey === 'string' ? secRaw.apiKey.trim() : '';
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(secRaw)) {
      if (k === 'apiKey' || k === 'clearApiKey') continue;
      copy[k] = v;
    }
    copy.hasApiKey = rawKey.length > 0;
    out[key] = copy;
  }
  if (typeof stored.updatedAtMs === 'number') {
    out.updatedAtMs = stored.updatedAtMs;
  }
  return out;
}

export function resolveMediaSectionFromModelProvider(
  db: HostDatabase,
  kind: MediaSectionKey,
  existingSec: Record<string, unknown>,
  incomingSec: Record<string, unknown>,
): Record<string, unknown> {
  const merged = mergeMediaSection(existingSec, incomingSec);
  if (kind === 'webSearch') return merged;

  const hasProviderIdProp = Object.prototype.hasOwnProperty.call(incomingSec, 'providerId');
  const prevProvId = typeof existingSec.providerId === 'string' ? existingSec.providerId.trim() : '';
  const rawProvId = hasProviderIdProp
    ? (typeof incomingSec.providerId === 'string' ? incomingSec.providerId.trim() : '')
    : prevProvId;
  const providerChanged = hasProviderIdProp && rawProvId !== prevProvId;

  if (hasProviderIdProp && !rawProvId) {
    delete merged.providerId;
    delete merged.providerName;
    delete merged.oauthAccountId;
    if (incomingSec.clearApiKey === true || (providerChanged && !incomingSec.apiKey)) {
      merged.apiKey = '';
    }
    return merged;
  }

  if (!rawProvId) return merged;
  const prov = db.getModelConfigRow().config.providers.find((p) => p.id === rawProvId);
  if (!prov) {
    merged.oauthAccountId = '';
    if (providerChanged && !incomingSec.apiKey) {
      merged.apiKey = '';
    }
    return merged;
  }

  const cleanBase = prov.baseUrl.replace(/\/+$/, '');
  const providerKind = detectMediaProviderKind(cleanBase, prov.oauthProviderId, prov.id);
  const derived = deriveMediaEndpointForProvider(kind, providerKind, cleanBase);
  const explicitBaseOverride =
    !providerChanged &&
    typeof incomingSec.baseUrl === 'string' &&
    incomingSec.baseUrl.trim() !== '' &&
    incomingSec.baseUrl.trim() !== String(existingSec.baseUrl || '').trim();
  const explicitEpOverride =
    !providerChanged &&
    typeof incomingSec.endpoint === 'string' &&
    incomingSec.endpoint.trim() !== '' &&
    incomingSec.endpoint.trim() !== String(existingSec.endpoint || '').trim();

  merged.providerId = prov.id;
  merged.providerName = prov.name;
  merged.provider = providerKind;
  if (providerChanged || !explicitBaseOverride) {
    merged.baseUrl = derived.baseUrl;
    if (derived.url) merged.url = derived.url;
    else if (kind !== 'realtimeVoice') delete merged.url;
  }
  if (providerChanged || !explicitEpOverride) {
    merged.endpoint = derived.endpoint;
  }
  if (prov.authType === 'oauth' && prov.oauthAccountId) {
    merged.oauthAccountId = prov.oauthAccountId;
    delete merged.apiKey;
  } else {
    merged.oauthAccountId = '';
    const activeKey = resolveActiveProviderCredentials(prov).apiKey ?? '';
    if (!incomingSec.apiKey) {
      merged.apiKey = activeKey;
    }
  }
  if (kind === 'tts' && providerKind === 'fish' && typeof merged.voice === 'string' && merged.voice.trim()) {
    merged.referenceId = merged.voice.trim();
  }
  return merged;
}

export function resolveAllAdminMediaSectionsLive(db: HostDatabase): Record<string, unknown> {
  const raw = db.getJsonScope<Record<string, unknown>>('media_config', {});
  const cur = normalizeMediaConfig(raw);
  const next: Record<string, unknown> = { ...cur };
  for (const key of MEDIA_SECTION_KEYS) {
    if (key === 'webSearch') continue;
    next[key] = resolveMediaSectionFromModelProvider(
      db,
      key,
      (cur[key] ?? {}) as Record<string, unknown>,
      {},
    );
  }
  return next;
}

function mapRawVoiceCandidates(
  rawList: unknown,
  defaultProvider: string,
): VoiceCandidateConfig[] {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map((c) => {
      const id = String(c.id || c.referenceId || c.voice || '').trim();
      const name = String(c.name || id).trim();
      const langs = Array.isArray(c.languages) ? c.languages.map(String).filter(Boolean) : undefined;
      const tags = Array.isArray(c.tags)
        ? c.tags.map(String).filter(Boolean)
        : Array.isArray(c.keywords)
          ? c.keywords.map(String).filter(Boolean)
          : undefined;
      const provider = String(c.provider || defaultProvider || 'openai');
      const refId =
        typeof c.referenceId === 'string' && c.referenceId.trim()
          ? c.referenceId.trim()
          : provider === 'fish'
            ? id
            : undefined;
      const voice = typeof c.voice === 'string' && c.voice.trim() ? c.voice.trim() : id;
      return {
        id,
        name,
        provider,
        ...(refId ? { referenceId: refId } : {}),
        voice,
        ...(langs && langs.length > 0 ? { languages: langs } : {}),
        ...(tags && tags.length > 0 ? { keywords: tags } : {}),
      };
    })
    .filter((c) => c.id.length > 0);
}

export function buildExternalAdminMediaResolver(db: HostDatabase): ExternalAdminMediaResolver {
  return {
    getSpeechConfig(): SpeechFileConfig | null {
      const raw = db.getJsonScope<Record<string, unknown>>('media_config', {});
      if (!raw || !raw.stt || typeof raw.stt !== 'object' || Array.isArray(raw.stt)) {
        return null;
      }
      const cur = normalizeMediaConfig(raw);
      const stt = resolveMediaSectionFromModelProvider(
        db,
        'stt',
        (cur.stt ?? {}) as Record<string, unknown>,
        {},
      );
      const provider = typeof stt.provider === 'string' ? stt.provider.trim() : '';
      const providerId = typeof stt.providerId === 'string' ? stt.providerId.trim() : '';
      const oauthAccountId = typeof stt.oauthAccountId === 'string' ? stt.oauthAccountId.trim() : '';
      const endpoint =
        (typeof stt.endpoint === 'string' && stt.endpoint.trim()) ||
        (typeof stt.baseUrl === 'string' && stt.baseUrl.trim()) ||
        '';
      const apiKey = typeof stt.apiKey === 'string' ? stt.apiKey.trim() : '';
      if (provider === 'host-native' && !providerId && !endpoint && !oauthAccountId) {
        return null;
      }
      if (!endpoint && !oauthAccountId && !providerId) {
        return null;
      }
      return {
        version: 1,
        enabled: stt.enabled !== false,
        ...(provider ? { provider } : {}),
        ...(providerId ? { providerId } : {}),
        ...(oauthAccountId ? { oauthAccountId } : {}),
        ...(endpoint ? { endpoint } : {}),
        ...(apiKey && !oauthAccountId ? { apiKey } : {}),
        ...(typeof stt.model === 'string' && stt.model.trim() ? { model: stt.model.trim() } : {}),
        ...(typeof stt.language === 'string' && stt.language.trim() ? { language: stt.language.trim() } : {}),
      };
    },

    getVoiceConfig(): VoiceFileConfig | null {
      const raw = db.getJsonScope<Record<string, unknown>>('media_config', {});
      const hasTts = Boolean(raw && raw.tts && typeof raw.tts === 'object' && !Array.isArray(raw.tts));
      const hasRt = Boolean(
        raw && raw.realtimeVoice && typeof raw.realtimeVoice === 'object' && !Array.isArray(raw.realtimeVoice),
      );
      if (!hasTts && !hasRt) {
        return null;
      }
      const cur = normalizeMediaConfig(raw);
      const rt = resolveMediaSectionFromModelProvider(
        db,
        'realtimeVoice',
        (cur.realtimeVoice ?? {}) as Record<string, unknown>,
        {},
      );
      const tts = resolveMediaSectionFromModelProvider(
        db,
        'tts',
        (cur.tts ?? {}) as Record<string, unknown>,
        {},
      );
      const provider = typeof tts.provider === 'string' ? tts.provider.trim().toLowerCase() : '';
      const providerId = typeof tts.providerId === 'string' ? tts.providerId.trim() : '';
      const oauthAccountId = typeof tts.oauthAccountId === 'string' ? tts.oauthAccountId.trim() : '';
      const endpoint =
        (typeof tts.endpoint === 'string' && tts.endpoint.trim()) ||
        (typeof tts.baseUrl === 'string' && tts.baseUrl.trim()) ||
        '';
      const apiKey = typeof tts.apiKey === 'string' ? tts.apiKey.trim() : '';
      if (provider === 'host-native' && !providerId && !endpoint && !oauthAccountId) {
        return null;
      }

      let referenceId = typeof tts.referenceId === 'string' ? tts.referenceId.trim() : '';
      let voice = typeof tts.voice === 'string' ? tts.voice.trim() : '';
      if (provider === 'fish') {
        if (!referenceId && voice && voice !== 'alloy') {
          referenceId = voice;
        }
        if (referenceId && (voice === 'alloy' || voice === referenceId)) {
          voice = '';
        }
      }

      let candidates = mapRawVoiceCandidates(tts.voiceCandidates, provider || 'openai');
      if (candidates.length === 0) {
        const fetchedCache = db.getJsonScope<Record<string, { voices?: unknown }>>('media_fetched_voices', {});
        const cacheKey = providerId || provider;
        const entry =
          (cacheKey ? fetchedCache[cacheKey] : undefined) ??
          (provider === 'fish' ? fetchedCache.fish : undefined);
        if (entry?.voices) {
          candidates = mapRawVoiceCandidates(entry.voices, provider || 'openai');
        }
      }

      const enabled = hasRt && typeof (raw.realtimeVoice as Record<string, unknown>).enabled === 'boolean'
        ? rt.enabled !== false
        : tts.enabled !== false;

      return {
        version: 1,
        enabled,
        tts: {
          enabled: tts.enabled !== false,
          ...(provider ? { provider } : {}),
          ...(providerId ? { providerId } : {}),
          ...(oauthAccountId ? { oauthAccountId } : {}),
          ...(endpoint ? { endpoint } : {}),
          ...(apiKey && !oauthAccountId ? { apiKey } : {}),
          ...(typeof tts.model === 'string' && tts.model.trim() ? { model: tts.model.trim() } : {}),
          ...(referenceId ? { referenceId } : {}),
          voice,
          ...(typeof tts.speed === 'number' && Number.isFinite(tts.speed) ? { speed: tts.speed } : {}),
          ...(typeof tts.latency === 'string' && tts.latency.trim() ? { latency: tts.latency.trim() } : {}),
          ...(typeof tts.timeoutMs === 'number' && Number.isFinite(tts.timeoutMs) ? { timeoutMs: tts.timeoutMs } : {}),
        },
        ...(candidates.length > 0 ? { selection: { enabled: true, candidates } } : {}),
      };
    },

    getMediaConfig(fileFallback: MediaFileConfig | null): MediaFileConfig | null {
      const raw = db.getJsonScope<Record<string, unknown>>('media_config', {});
      const hasImg = Boolean(raw?.imageGen && typeof raw.imageGen === 'object' && !Array.isArray(raw.imageGen));
      const hasVid = Boolean(raw?.videoGen && typeof raw.videoGen === 'object' && !Array.isArray(raw.videoGen));
      if (!hasImg && !hasVid) return fileFallback;

      const cur = normalizeMediaConfig(raw);
      let providers: MediaProviderConfig[] = Array.isArray(fileFallback?.providers)
        ? [...fileFallback!.providers!]
        : [];
      let models: MediaModelConfig[] = Array.isArray(fileFallback?.models)
        ? [...fileFallback!.models!]
        : [];
      const defaults: NonNullable<MediaFileConfig['defaults']> = { ...(fileFallback?.defaults ?? {}) };
      let changed = false;

      if (hasImg) {
        const img = resolveMediaSectionFromModelProvider(
          db,
          'imageGen',
          (cur.imageGen ?? {}) as Record<string, unknown>,
          {},
        );
        const imgModel = typeof img.model === 'string' ? img.model.trim() : '';
        const imgBase =
          (typeof img.baseUrl === 'string' && img.baseUrl.trim()) ||
          (typeof img.endpoint === 'string' && img.endpoint.trim().replace(/\/(images\/generations|responses)\/?$/i, '')) ||
          '';
        const oauthAcctId = typeof img.oauthAccountId === 'string' ? img.oauthAccountId.trim() : '';
        const apiKey = typeof img.apiKey === 'string' ? img.apiKey.trim() : '';
        const isOpenRouterImg = img.provider === 'openrouter' || imgBase.toLowerCase().includes('openrouter.ai');
        const isCodexImg = img.provider === 'openai-codex' || imgBase.toLowerCase().includes('chatgpt.com/backend-api/codex');
        if (imgModel && (imgBase || oauthAcctId)) {
          const mediaProvId =
            (typeof img.providerId === 'string' && img.providerId.trim()) ||
            (isCodexImg ? 'prov-oauth-openai-codex' : isOpenRouterImg ? 'prov-openrouter-free' : 'admin-image-default');
          const mediaModelId = `admin-img:${mediaProvId}:${imgModel}`;
          const provEntry: MediaProviderConfig = {
            id: mediaProvId,
            name: typeof img.providerName === 'string' ? img.providerName : String(img.provider || 'OpenAI'),
            adapter: isOpenRouterImg ? 'openrouter-images' : isCodexImg ? 'chatgpt-codex-images' : 'openai-images',
            baseUrl: (imgBase.replace(/\/chat\/completions\/?$/i, '') || 'https://chatgpt.com/backend-api/codex').replace(/\/+$/, ''),
            enabled: img.enabled !== false,
            ...(oauthAcctId ? { oauthAccountId: oauthAcctId } : {}),
            ...(apiKey && !oauthAcctId ? { apiKey } : {}),
          };
          providers = [...providers.filter((p) => p?.id !== mediaProvId), provEntry];
          const modelEntry: MediaModelConfig = {
            id: mediaModelId,
            providerId: mediaProvId,
            model: imgModel,
            kind: 'image',
            enabled: img.enabled !== false,
            name: imgModel,
          };
          models = [...models.filter((m) => m?.id !== mediaModelId), modelEntry];
          defaults.image = mediaModelId;
          changed = true;
        }
      }

      if (hasVid) {
        const vid = resolveMediaSectionFromModelProvider(
          db,
          'videoGen',
          (cur.videoGen ?? {}) as Record<string, unknown>,
          {},
        );
        const vidModel = typeof vid.model === 'string' ? vid.model.trim() : '';
        const vidBase =
          (typeof vid.baseUrl === 'string' && vid.baseUrl.trim()) ||
          (typeof vid.endpoint === 'string' && vid.endpoint.trim().replace(/\/videos\/?$/i, '')) ||
          '';
        const apiKey = typeof vid.apiKey === 'string' ? vid.apiKey.trim() : '';
        const isOpenRouterVid = vid.provider === 'openrouter' || vidBase.toLowerCase().includes('openrouter.ai');
        if (vidModel && vidBase) {
          const vidProvId =
            (typeof vid.providerId === 'string' && vid.providerId.trim()) ||
            (isOpenRouterVid ? 'prov-openrouter-free' : 'admin-video-default');
          const vidProvKey = `${vidProvId}:video`;
          const mediaModelId = `admin-vid:${vidProvId}:${vidModel}`;
          const provEntry: MediaProviderConfig = {
            id: vidProvKey,
            name: typeof vid.providerName === 'string' ? vid.providerName : String(vid.provider || 'OpenRouter'),
            adapter: isOpenRouterVid ? 'openrouter-videos' : 'openai-videos',
            baseUrl: vidBase.replace(/\/videos\/?$/i, '').replace(/\/+$/, ''),
            enabled: vid.enabled !== false,
            ...(apiKey ? { apiKey } : {}),
          };
          providers = [...providers.filter((p) => p?.id !== vidProvKey), provEntry];
          const modelEntry: MediaModelConfig = {
            id: mediaModelId,
            providerId: vidProvKey,
            model: vidModel,
            kind: 'video',
            enabled: vid.enabled !== false,
            name: vidModel,
          };
          models = [...models.filter((m) => m?.id !== mediaModelId), modelEntry];
          defaults.video = mediaModelId;
          changed = true;
        }
      }

      if (!changed) return fileFallback;
      return {
        version: 1,
        providers,
        models,
        defaults,
      };
    },

    getWebServicesConfig(fileFallback: WebServicesFileConfig | null): WebServicesFileConfig | null {
      const raw = db.getJsonScope<Record<string, unknown>>('media_config', {});
      if (!raw || !raw.webSearch || typeof raw.webSearch !== 'object' || Array.isArray(raw.webSearch)) {
        return fileFallback;
      }
      const wsCfg = normalizeMediaConfig(raw).webSearch as Record<string, unknown>;
      const wsProvider = typeof wsCfg.provider === 'string' ? wsCfg.provider.trim().toLowerCase() : '';
      const wsAdapter = wsProvider === 'custom' ? 'http-json' : wsProvider;
      if (!SUPPORTED_WEB_SEARCH_ADAPTERS.has(wsAdapter)) return fileFallback;

      const defaultWsBaseByAdapter: Record<string, string> = {
        'deepseek-tools': 'https://api.deepseek.com',
        tavily: 'https://api.tavily.com',
        brave: 'https://api.search.brave.com/res/v1/web/search',
        serper: 'https://google.serper.dev/search',
        duckduckgo: 'https://api.duckduckgo.com',
        exa: 'https://api.exa.ai',
      };
      const rawWsBase =
        (typeof wsCfg.baseUrl === 'string' && wsCfg.baseUrl.trim()) ||
        (typeof wsCfg.endpoint === 'string' && wsCfg.endpoint.trim()) ||
        defaultWsBaseByAdapter[wsAdapter] ||
        '';
      const shouldStripSuffix =
        wsAdapter === 'deepseek-tools' ||
        wsAdapter === 'responses-search' ||
        wsAdapter === 'tavily' ||
        wsAdapter === 'exa' ||
        wsAdapter === 'http-json' ||
        wsAdapter === 'anthropic-tools';
      const wsBase = shouldStripSuffix
        ? rawWsBase.replace(/\/(v1\/tools\/search|tools\/search|responses|messages|search)\/?$/i, '').replace(/\/+$/, '')
        : rawWsBase.replace(/\/+$/, '');
      const wsNeedsBase = wsAdapter === 'responses-search' || wsAdapter === 'http-json' || wsAdapter === 'anthropic-tools';
      if (!wsBase && wsNeedsBase) return fileFallback;

      const wsKey = typeof wsCfg.apiKey === 'string' ? wsCfg.apiKey.trim() : '';
      const wsModel = typeof wsCfg.model === 'string' ? wsCfg.model.trim() : '';
      const wsLabelMap: Record<string, string> = {
        'deepseek-tools': 'DeepSeek',
        'responses-search': wsModel ? `Responses Search (${wsModel})` : 'Responses Search',
        tavily: 'Tavily',
        brave: 'Brave Search',
        serper: 'Serper',
        duckduckgo: 'DuckDuckGo',
        exa: 'Exa',
        'http-json': 'Custom HTTP JSON Search',
        'anthropic-tools': 'Anthropic Tools Search',
      };

      const prevProvs: WebProviderConfig[] = Array.isArray(fileFallback?.providers)
        ? [...fileFallback!.providers!]
        : [];
      const isDefaultDeepSeek =
        wsAdapter === 'deepseek-tools' && wsBase.toLowerCase().includes('api.deepseek.com');
      const managedId = `admin-web-${wsAdapter}`;
      const matchIdx = prevProvs.findIndex(
        (p) =>
          p &&
          ((isDefaultDeepSeek &&
            (p.id === 'service-ef90c5d5' || String(p.baseUrl || '').toLowerCase().includes('api.deepseek.com'))) ||
            p.id === managedId ||
            (p.adapter === wsAdapter &&
              String(p.baseUrl || '').replace(/\/+$/, '').toLowerCase() === wsBase.toLowerCase() &&
              String(p.model || '') === wsModel)),
      );
      const existingProv = matchIdx >= 0 ? prevProvs[matchIdx]! : null;
      const targetId =
        (existingProv && typeof existingProv.id === 'string' && existingProv.id.trim()) ||
        (isDefaultDeepSeek ? 'service-ef90c5d5' : managedId);
      const entry: WebProviderConfig = {
        ...(existingProv ?? {}),
        id: targetId,
        name:
          (existingProv && typeof existingProv.name === 'string' && existingProv.name.trim()) ||
          wsLabelMap[wsAdapter] ||
          wsAdapter,
        adapter: wsAdapter,
        baseUrl: wsBase,
        enabled: wsCfg.enabled !== false,
        model: wsModel,
        ...(wsKey ? { apiKey: wsKey } : {}),
      };
      if (matchIdx >= 0) {
        prevProvs[matchIdx] = entry;
      } else {
        prevProvs.push(entry);
      }
      const prevDefaults = fileFallback?.defaults ?? {};
      return {
        version: 1,
        providers: prevProvs,
        defaults: {
          ...prevDefaults,
          ...(wsCfg.enabled !== false ? { search: targetId } : {}),
          ...(wsAdapter === 'deepseek-tools' && wsCfg.enabled !== false ? { fetch: targetId } : {}),
        },
        models: Array.isArray(fileFallback?.models) ? fileFallback!.models! : [],
      };
    },
  };
}
