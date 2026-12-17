// 言 · 本地存储 · 记录：结构迁移、各类数据的规整
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
const STORAGE_KEY = "yan-chat-v1";
const STORAGE_META_KEY = "__yanStorage";
const STORE_VERSION = 6;
const NEW_DRAFT_ID = "__new__";
// 旁注草稿在 store.drafts 里的键：thread:<对话id>:<旁注id>。正文草稿按对话 id 存（对话 id 不含冒号），两不相干
const SIDE_DRAFT_PREFIX = "thread:";
// 寄出后本页又新打的续稿：别页换过共享草稿时不覆盖人家那份，另存在 draftKey 前加这个前缀的一格（同样带冒号，不与对话 id 撞）。
// 续稿是那个页签自己的私稿：键里带着页签（tail:<页签>:<键>），别页看不见它、也不该把它写坏（见 02-conversation.js 的 tailDraft）
const TAIL_DRAFT_PREFIX = "tail:";
/** 专司里另配的一份：缺的补上，认不得的接口换回各职的起手（审查 OpenAI 兼容、生图硅基流动） @returns {Duty} */
function normalizeDuty(raw, api) {
  const d = raw && typeof raw === "object" ? raw : {};
  return {
    on: d.on === true,
    api: ["openai", "anthropic", "siliconflow", "chatgpt"].includes(d.api) ? d.api : api,
    baseUrl: String(d.baseUrl || ""),
    apiKey: String(d.apiKey || ""),
    model: String(d.model || ""),
    modelList: Array.isArray(d.modelList) ? d.modelList.map(String) : []
  };
}
/** @type {Store} */
const defaultStore = {
  version: STORE_VERSION,
  settings: {
    name: t("访客"),
    theme: "light",
    inkMotion: "on",
    compactTrail: false,
    font: "mixed",
    accent: "#9b5540",
    activeProfileId: "",
    presets: [],
    presetId: "",
    groups: [],
    autoTitle: true,
    notify: false,
    dutyReview: normalizeDuty(null, "openai"),
    memoryEnabled: true,
    dutyImage: normalizeDuty(null, "siliconflow"),
    pendingWorkdir: "",
    collapsedRepos: [],
    workdirNames: {},
    commandPolicyDefault: "ask",
    sandbox: true,
    toolReach: "anywhere",
    mcpServers: {},
    env: { packs: ["data", "office", "web"], pip: "", npm: "" }
  },
  profiles: [],
  conversations: [],
  memory: { items: [] },
  drafts: {}
};
// 结构迁移：缺的字段由下面的规整补上，这里只管「同一个字段换了意思」的那几回。
// 2026-10-01 断旧：v5 之前的几步（草稿、分叉、权限三档、全局思考档位、模型上的 system prompt）都已迁完多时，不再随带。
// v6：温度改为留空即不传、由接口定——此前新接入的模型都写着默认的 0.7，这一回清掉；亲手填了别的数的照留
function migrateStore(data) {
  if (data.version < 6) for (const p of Array.isArray(data.profiles) ? data.profiles : []) if (p?.temperature === 0.7) delete p.temperature;
  data.version = STORE_VERSION;
}
function normalizeCommandPolicy(value, fallback = "ask") {
  return ["ask", "review", "auto"].includes(value) ? value : fallback;
}
function normalizeStoreData(value) {
  try {
    if (!value || typeof value !== "object") return structuredClone(defaultStore);
    // 启动镜像自己的元数据不进入业务状态，也不随备份导出
    const { [STORAGE_META_KEY]: _storageMeta, ...plain } = value;
    let data = plain;
    if (!Number.isInteger(data.version)) data.version = 1;
    migrateStore(data);
    // 不再有的东西：浏览器内的旧卷宗、旧版的对话 / 卷宗目录（都已迁进存储根）
    delete data.library;
    const settings = { ...defaultStore.settings, ...(data.settings || {}) };
    settings.compactTrail = settings.compactTrail === true;
    settings.dutyReview = normalizeDuty(settings.dutyReview, "openai");
    // 旧专司开关迁到记忆页，保留开关选择；不再保留那份接口、密钥与模型。
    settings.memoryEnabled =
      typeof data.settings?.memoryEnabled === "boolean"
        ? data.settings.memoryEnabled
        : typeof data.settings?.dutyMemory?.on === "boolean"
          ? data.settings.dutyMemory.on
          : data.memory?.enabled !== false;
    delete settings.dutyMemory;
    settings.dutyImage = normalizeDuty(settings.dutyImage, "siliconflow");
    delete settings.chatsDir;
    delete settings.archiveDir;
    delete settings.reasoning;
    delete settings.workAutoDefault;
    delete settings.archiveRead;
    delete settings.toolRounds;
    delete settings.subRounds;
    // mirror：早先页面上可选下载源，现由桥接自己比，旧存档里的这一项丢掉
    const { mirror: _mirror, ...env } = settings.env && typeof settings.env === "object" ? settings.env : {};
    settings.env = {
      ...defaultStore.settings.env,
      ...env,
      packs: Array.isArray(env.packs) ? [...new Set(env.packs.map(String))] : [...defaultStore.settings.env.packs],
      pip: String(env.pip || ""),
      npm: String(env.npm || "")
    };
    const profiles = (Array.isArray(data.profiles) ? data.profiles : [])
      .filter(p => p && typeof p === "object")
      .map(({ source, systemPrompt, ...p }) => ({
        ...p,
        // 借 Codex CLI 登录的「Codex 订阅」换成了官方登录的「ChatGPT 订阅」
        ...(p.api === "codex" ? { api: "chatgpt" } : {}),
        ...(p.reasoning !== undefined ? { reasoning: normalizeReasoning(p.reasoning) } : {})
      }));
    settings.presets = normalizePresets(settings.presets);
    if (!settings.presets.some(preset => preset.id === settings.presetId)) settings.presetId = "";
    settings.groups = (Array.isArray(settings.groups) ? settings.groups : [])
      .filter(group => group && typeof group === "object" && group.id)
      .map(group => ({
        id: String(group.id),
        name: String(group.name || "").trim() || t("未命名"),
        createdAt: String(group.createdAt || new Date().toISOString()),
        presetId: settings.presets.some(preset => preset.id === String(group.presetId || "")) ? String(group.presetId) : "",
        workdir: String(group.workdir || "")
      }));
    // 目录组自起的名字（键：目录），只改侧栏显示、不动真实目录；空名与空键不存
    settings.workdirNames = Object.fromEntries(
      Object.entries(settings.workdirNames && typeof settings.workdirNames === "object" ? settings.workdirNames : {})
        .map(([dir, name]) => [
          String(dir),
          String(name || "")
            .replace(/\s+/g, " ")
            .trim()
        ])
        .filter(([dir, name]) => dir && name)
    );
    return {
      ...structuredClone(defaultStore),
      ...data,
      settings,
      profiles,
      conversations: (Array.isArray(data.conversations) ? data.conversations : []).map(normalizeConversation),
      drafts: normalizeDrafts(data.drafts),
      memory: normalizeMemory(data.memory)
    };
  } catch {
    return structuredClone(defaultStore);
  }
}
/** @returns {Preset[]} */
function normalizePresets(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .filter(item => item && typeof item === "object" && item.id)
    .map(normalizePreset)
    .filter(preset => {
      if (seen.has(preset.id)) return false;
      seen.add(preset.id);
      return true;
    });
}
/** @returns {Preset} */
function normalizePreset(value) {
  // 旧预设缺这栏等同全给；坏格式不能把原先有限的能力扩大到全给。
  const names = list => (list == null ? null : Array.isArray(list) ? [...new Set(list.filter(name => typeof name === "string"))] : []);
  return {
    id: String(value.id || uid()),
    name: String(value.name || "").trim() || t("未命名"),
    prompt: String(value.prompt || ""),
    tools: names(value.tools),
    mcp: names(value.mcp),
    profileId: String(value.profileId || ""),
    policy: ["ask", "review", "auto"].includes(value.policy) ? value.policy : ""
  };
}
/** @param {any} value @returns {Conversation} */
// 旧版留下的两个字段（ended 整段锁死、workAuto 径行开关）读到即去掉
function normalizeConversation({ ended, workAuto, ...c }) {
  return /** @type {Conversation} */ ({
    ...c,
    commandPolicy: normalizeCommandPolicy(c.commandPolicy),
    reasoning: normalizeReasoning(c.reasoning),
    // 旧版在压缩开始时就先落一个 compacting 分隔：页面若在摘要生成前关掉，它会留下来把历史长期截断；启动时清掉
    messages: (Array.isArray(c.messages) ? c.messages : []).filter(m => !(m?.role === "context" && m.compacting)),
    forks: Array.isArray(c.forks) ? c.forks : [],
    threads: Array.isArray(c.threads) ? c.threads : []
  });
}
// localStorage 里那份：新版只有配置（split 标记），旧版是整份记录（带 revision / dbOnly 的是 IndexedDB 时期的镜像，什么都没带的是更老的版本或测试灌的）
function readLocalStoreRecord() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!data || typeof data !== "object") return null;
    const meta = data[STORAGE_META_KEY];
    return {
      data,
      revision: Number(meta?.revision) || 0,
      dbOnly: meta?.dbOnly === true,
      split: meta?.split === true,
      // 正文与基准分键存：正文旁记着写它时的基准指纹与「还有没有未确认的改动」（见 20-config.js 的 rememberConfigBase）
      base: typeof meta?.base === "string" ? meta.base : "",
      dirty: meta?.dirty === true,
      // 有没有这套标记：旧版缓存没写，判「正文是不是本页的编辑」时照旧按老规矩来
      tagged: typeof meta?.dirty === "boolean",
      // 旧版是纯 id 的名单，新版是 [id, 删除时刻]：两样都认（见 30-chats.js 的 hydrateStore 与 deleteConversationStorage）
      pendingDeletes: Array.isArray(meta?.pendingDeletes)
        ? meta.pendingDeletes.filter(Boolean).map(item => (Array.isArray(item) ? [String(item[0]), Number(item[1]) || 0] : String(item)))
        : [],
      managed: !!meta
    };
  } catch {
    return null;
  }
}
function loadStore() {
  return normalizeStoreData(readLocalStoreRecord()?.data);
}
// 开页时记下配置缓存的正文与基准：正文只序列化一次，指纹就从这一份算（见 30-chats.js 的 hydrateStore）；
// 基准指纹与「有没有未确认的改动」来自 localStorage 里正文旁写的元数据，syncConfigWithDisk 拿它判是不是本页的编辑
// （见 20-config.js 的 restoreConfigBase）。启动与测试都经 hydrateStore 走这一处，别另写读取口径
function readConfigCache() {
  const local = readLocalStoreRecord(),
    bootText = JSON.stringify(metaOf());
  return {
    local,
    base: local?.base || "",
    dirty: local?.dirty === true,
    tagged: local?.tagged === true,
    bootText,
    hash: hashText(bootText)
  };
}
// 旧版草稿只存一段字符串；统一成 { text, attachments, quote }，此后各处只认对象
/** @returns {Draft} */
function normalizeDraft(value) {
  if (typeof value === "string") return { text: value, attachments: [], quote: null };
  if (!value || typeof value !== "object") return { text: "", attachments: [], quote: null };
  return {
    text: String(value.text || ""),
    attachments: Array.isArray(value.attachments) ? value.attachments : [],
    // 游目圈点的引文另带给模型的一份（model）与网址（url）：漏了，模型便不知道圈在哪、引文也回不到那一页
    quote:
      value.quote && typeof value.quote === "object" && value.quote.text
        ? {
            text: String(value.quote.text),
            messageId: String(value.quote.messageId || ""),
            ...(value.quote.model ? { model: String(value.quote.model) } : {}),
            ...(value.quote.url ? { url: String(value.quote.url) } : {}),
            ...(value.quote.image ? { image: String(value.quote.image) } : {})
          }
        : null,
    ...(value.updatedAt ? { updatedAt: value.updatedAt } : {})
  };
}
/** @returns {Record<string, Draft>} */
function normalizeDrafts(drafts) {
  /** @type {Record<string, Draft>} */
  const out = {};
  if (drafts && typeof drafts === "object" && !Array.isArray(drafts))
    for (const [key, value] of Object.entries(drafts)) out[key] = normalizeDraft(value);
  return out;
}
function cleanMemoryCategory(value) {
  return (
    String(value || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 24) || "未分类"
  );
}
// 记忆一类一项（见 11-memory.js）：旧版一条一事的同类几条、两处各起的同名一类，读入时并成一项——全文依次接起（旧的在前），
// 已有的行不重接，日子取最近的
function normalizeMemory(memory) {
  /** @type {Map<string, MemoryItem>} */
  const byName = new Map();
  const items = (Array.isArray(memory?.items) ? memory.items : [])
    .filter(item => item?.id && typeof item.text === "string" && item.text.trim())
    .sort((a, b) => String(a.updatedAt || a.createdAt || "").localeCompare(String(b.updatedAt || b.createdAt || "")));
  for (const item of items) {
    const category = cleanMemoryCategory(item.category),
      updatedAt = String(item.updatedAt || item.createdAt || now()),
      text = item.text.trim(),
      same = byName.get(category);
    if (!same) byName.set(category, { id: String(item.id), category, text, updatedAt });
    else {
      const had = new Set(same.text.split("\n").map(line => line.trim())),
        more = text.split("\n").filter(line => !had.has(line.trim()));
      if (more.length) same.text = `${same.text}\n${more.join("\n")}`;
      if (updatedAt > same.updatedAt) same.updatedAt = updatedAt;
    }
  }
  return { items: [...byName.values()] };
}
