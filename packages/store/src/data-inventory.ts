/**
 * 用户数据清单（Data Inventory）。
 *
 * 解决的问题：导出与注销此前是两份**手写 SQL 清单**，新增一张用户表时
 * 很容易只改其中一处，或者两处都忘。历史事故已经发生过两次：
 *   - CRDT 编辑日志（`crdt:<id>`）既不在导出包里、也不在注销删除清单里；
 *   - 工作区明文迁出后，vault 里的历史残留没有被清。
 *
 * 现在把「哪些表属于某个用户、以哪一列归属、注销时怎么处理」集中到这张表：
 *   - `delete`     ：按 owner 列精确删除（通用路径，由 deleteUserData 循环执行）
 *   - `nullify`    ：保留聚合价值，抹掉身份（llm_usage）
 *   - `key-prefix` ：以 `前缀 + identity` 存储的 KV 行（vault / workspace）
 *   - `custom`     ：有额外副作用（计数器、别名双列、users 行），单独实现
 *
 * P1-3 起清单同时驱动数据主权三件套：每个域必须声明 merge（身份合并）、
 * export（导出）、import（导入恢复）策略。merge 的 move/dedupe-lww/drop 由
 * identity.ts 通用搬迁器执行，custom 必须登记在 MERGE_CUSTOM_DOMAIN_IDS；
 * export 声明可导出的域由契约测试造数验证真实发出；import 不恢复的域必须
 * 在响应 ignoredFields 申报。新增用户表时三件套策略缺一即测试红——
 * mergeIdentity 漏搬 8 表、pluginAuthorProfile 声明未发出、导入静默剥离
 * 六类资产，都是「靠人记」时代的事故（recon-p13.md）。
 *
 * 守护测试（packages/store/test/data-inventory.test.ts）会遍历真实库的
 * `sqlite_master`：任何带用户归属列、却既没登记也没豁免的表，测试直接红；
 * packages/store/test/data-sovereignty-contract.test.ts 守三件套完备性。
 * 这样「新增用户表」不再依赖人记得改注销/合并/导出/导入四处逻辑。
 */

export type UserDataDisposition = "delete" | "nullify" | "key-prefix" | "custom" | "retain";

/**
 * 身份合并策略（P1-3 清单驱动）：
 *  - `move`        ：直接改归属（通用搬迁器执行 UPDATE owner）
 *  - `dedupe-lww`  ：按去重键与目标行冲突时以 updatedAtColumn 决胜负（通用搬迁器）
 *  - `custom`      ：有额外语义（计数器守恒、哈希重键、E2EE 等），identity.ts 手写，
 *                    且必须登记在 MERGE_CUSTOM_DOMAIN_IDS（契约测试交叉核对）
 *  - `drop`        ：源行删除不迁移（凭据/会话/令牌绝不跨身份迁移）
 */
export type MergeMode = "move" | "dedupe-lww" | "custom" | "drop";

export interface MergePolicy {
  mode: MergeMode;
  /** dedupe-lww 的去重键（不含归属列） */
  dedupeKeys?: readonly string[];
  /** dedupe-lww 的决胜负时间列 */
  updatedAtColumn?: string;
  /** dedupe-lww 的墓碑列：源墓碑不搬迁（与收藏/考试口径一致：合并从不凭源墓碑删目标数据） */
  tombstoneColumn?: string;
  note: string;
}

/**
 * 导出策略（P1-3 清单驱动）：
 *  - `full`              ：全量导出用户内容
 *  - `summary`           ：只导出聚合/元信息（如事件聚合、金库版本）
 *  - `redacted`          ：导出脱敏子集（LLM 配置去密钥）
 *  - `never-credential`  ：凭据/会话/令牌，绝不导出
 *  - `never-machine`     ：机器状态/瞬时投递，非用户撰写内容
 *  - `never-governance`  ：治理审计数据（举报），不进用户导出包
 */
export type ExportMode = "full" | "summary" | "redacted" | "never-credential" | "never-machine" | "never-governance";

export interface ExportPolicy {
  mode: ExportMode;
  note: string;
}

/**
 * 导入策略（P1-3 清单驱动）：
 *  - `restore`         ：导入时恢复（必须同时可导出，往返对称）
 *  - `ignore-declared` ：不恢复，但导入响应 ignoredFields 必须如实申报（绝不静默剥离）
 */
export type ImportMode = "restore" | "ignore-declared";

export interface ImportPolicy {
  mode: ImportMode;
  note: string;
}

export interface UserDataDomain {
  /** 稳定标识，同时用作 UserDataDeletionCounts 的键（没有对应计数时为空） */
  id: string;
  table: string;
  /** 归属列；custom 域可能有多列（如 identity_aliases 的 alias/canonical） */
  ownerColumns: readonly string[];
  disposition: UserDataDisposition;
  /** 导出包里的字段名；为空表示该域不导出（密文/机器数据） */
  exportField?: string;
  /** 身份合并策略（P1-3）：未声明即契约测试红 */
  merge: MergePolicy;
  /** 导出策略（P1-3）：未声明即契约测试红 */
  export: ExportPolicy;
  /** 导入策略（P1-3）：未声明即契约测试红 */
  import: ImportPolicy;
  /** 为什么这样处理——留给下一个改这张表的人 */
  note: string;
}

export const USER_DATA_DOMAINS: readonly UserDataDomain[] = [
  {
    id: "favorites",
    table: "favorites",
    ownerColumns: ["user_id"],
    disposition: "delete",
    exportField: "favorites",
    note: "收藏条目；同时被 purgeSite 按 site_id 清理",
    merge: { mode: "custom", note: "冲突按 updated_at 决胜负（源胜带 note/tags/folder，墓碑同 LWW），见 identity.ts" },
    export: { mode: "full", note: "收藏条目全量（含 tags），上限与导入同源" },
    import: { mode: "restore", note: "按 siteId 恢复，文件夹按名映射，已有收藏跳过" },
  },
  {
    id: "favoriteFolders",
    table: "favorite_folders",
    ownerColumns: ["user_id"],
    disposition: "delete",
    exportField: "favoriteFolders",
    note: "收藏夹",
    merge: { mode: "move", note: "id 全局唯一，直接改归属，收藏 folder_id 引用保持有效" },
    export: { mode: "full", note: "收藏夹全量" },
    import: { mode: "restore", note: "按名去重并建立旧 id 映射" },
  },
  {
    id: "favoriteAskEmbeddings",
    table: "favorite_ask_embeddings",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "问问我的收藏的收藏向量（P1-1 线A 1b）：由收藏本体派生的检索向量，可随时重算，派生数据不进导出包；注销必须删净（向量含备注语义，不得残留）",
    merge: { mode: "dedupe-lww", dedupeKeys: ["site_id"], updatedAtColumn: "updated_at", note: "向量按 (user_id, site_id) 决胜负；读路径以 text_hash 校验复用，收藏合并后文本变化的过期向量会被识别并重算" },
    export: { mode: "never-machine", note: "派生向量可由收藏本体经 favorite_ask_backfill 重算，不进导出包" },
    import: { mode: "ignore-declared", note: "向量不恢复，导入后由 backfill 按恢复的收藏重建" },
  },
  {
    id: "publicPages",
    table: "public_pages",
    ownerColumns: ["owner_identity"],
    disposition: "delete",
    exportField: "publicPages",
    note: "公开导航页（Batch 3 第 6 项）：用户把收藏文件夹发布成的公开页；注销必须删净，下线后的公开链接随之失效",
    merge: { mode: "move", note: "改归属不改 slug，公开链接合并后继续可达；folder_id 随收藏夹一并迁移保持有效" },
    export: { mode: "full", note: "公开页全量（含未发布）" },
    import: { mode: "restore", note: "slug 全局唯一：他人占用则跳过申报，本人已有跳过，folder 按映射恢复" },
  },
  {
    id: "comparisonSnapshots",
    table: "comparison_snapshots",
    ownerColumns: ["owner_identity"],
    disposition: "delete",
    exportField: "comparisonSnapshots",
    note: "对照快照（Batch 4 Phase 2 P2-3）：冻结的对照表（站点 id + 7 维格子全表）；注销必须删净",
    merge: { mode: "move", note: "写入路由登录专属，匿名来源通常无行；有行则搬，防未来放开匿名写入时静默丢失" },
    export: { mode: "full", note: "快照原文全量" },
    import: { mode: "restore", note: "保原 id 与 created_at 直写；id 被他人占用时重建 id 并申报" },
  },
  {
    id: "comparisonSnapshotShares",
    table: "comparison_snapshot_shares",
    ownerColumns: ["owner_identity"],
    disposition: "delete",
    exportField: "comparisonSnapshotShares",
    note: "对照分享（P2-4）：快照的公开副本；注销必须删净，下线/删除后 slug 失效",
    merge: { mode: "move", note: "写入路由登录专属，匿名来源通常无行；有行则搬（slug 不变，公开链接不断）" },
    export: { mode: "full", note: "分享冻结副本全量" },
    import: { mode: "restore", note: "随快照 id 映射恢复；slug 被他人占用跳过申报" },
  },
  {
    id: "sitePrices",
    table: "site_prices",
    ownerColumns: ["owner_identity"],
    disposition: "delete",
    exportField: "sitePrices",
    note: "对照价格数值（P2-2）：用户手工填写或官方页抓取的价格记录；注销必须删净",
    merge: { mode: "move", note: "写入路由登录专属，匿名来源通常无行；有行则搬" },
    export: { mode: "full", note: "价格记录全量" },
    import: { mode: "restore", note: "按 (owner, site) upsert，目标更新则跳过（updated_at 决胜负）" },
  },
  {
    id: "customSites",
    table: "user_custom_sites",
    ownerColumns: ["user_id"],
    disposition: "delete",
    exportField: "customSites",
    note: "用户自定义站点（用户在用户中心自加的网址）；注销必须删净",
    merge: { mode: "move", note: "id 主键无冲突，直接改归属" },
    export: { mode: "full", note: "自定义站点全量（P1-3 补齐，原「本期不进导出包」作废）" },
    import: { mode: "restore", note: "按 url 去重恢复并还原 sort_order，上限跳过申报" },
  },
  {
    id: "wantedSearches",
    table: "wanted_searches",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "wantedSearches",
    note: "待找（零结果存为待找的查询词）；注销必须删净",
    merge: { mode: "custom", note: "(identity, query) 去重：已通知状态胜未通知，其余保留目标，见 identity.ts" },
    export: { mode: "full", note: "待找全量（含通知状态，P1-3 补齐）" },
    import: { mode: "restore", note: "经 createWantedSearch 恢复并回填通知状态，上限跳过申报" },
  },
  {
    id: "userSyncState",
    table: "user_sync_state",
    ownerColumns: ["identity"],
    disposition: "delete",
    note: "同步成功/失败水位（第 15 项）：只记时间戳与有限枚举错误码，不记内容；注销必须删净",
    merge: { mode: "dedupe-lww", dedupeKeys: ["domain"], updatedAtColumn: "updated_at", note: "同步水位按 domain 决胜负，丢失仅致一次全量重拉" },
    export: { mode: "never-machine", note: "同步水位是机器状态，导出无意义" },
    import: { mode: "ignore-declared", note: "水位不恢复，下次同步自动重建" },
  },
  {
    id: "watchEntries",
    table: "watch_entries",
    ownerColumns: ["user_id"],
    disposition: "delete",
    exportField: "watchEntries",
    note: "追剧清单条目（剧名/进度/节奏标注都是用户自记内容）；注销必须删净",
    merge: { mode: "dedupe-lww", dedupeKeys: ["drama_key"], updatedAtColumn: "updated_at", tombstoneColumn: "deleted_at", note: "按 (user_id, drama_key) 决胜负；源墓碑不搬迁" },
    export: { mode: "full", note: "追剧条目全量（活行，P1-3 补齐）" },
    import: { mode: "restore", note: "经 applyWatchOps 以导出 updated_at 作 LWW 时间戳恢复" },
  },
  {
    id: "examFollows",
    table: "exam_follows",
    ownerColumns: ["user_id"],
    disposition: "delete",
    exportField: "examFollows",
    note: "考试关注（U-379：关注的考试 + 已勾选的考前节点，与追剧清单同款云同步）；注销必须删净",
    merge: { mode: "dedupe-lww", dedupeKeys: ["exam_id"], updatedAtColumn: "updated_at", tombstoneColumn: "deleted_at", note: "按 (user_id, exam_id) 决胜负；源墓碑不搬迁（与原手写口径一致）" },
    export: { mode: "full", note: "考试关注全量（活行，P1-3 补齐）" },
    import: { mode: "restore", note: "经 applyExamFollowOps 以导出 updated_at 作 LWW 时间戳恢复" },
  },
  {
    id: "dramaCheckStates",
    table: "drama_check_states",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "短剧新集检查状态（服务端按关注剧目记的上次集数与检查时间）；注销必须删除",
    merge: { mode: "dedupe-lww", dedupeKeys: ["drama_key"], updatedAtColumn: "updated_at", note: "服务端检查状态随追剧搬迁，冲突取更新者" },
    export: { mode: "never-machine", note: "服务端检查状态可由检查任务重建，不进导出包" },
    import: { mode: "ignore-declared", note: "检查任务按恢复后的追剧清单重建" },
  },
  {
    id: "searchHistory",
    table: "search_history",
    ownerColumns: ["user_id"],
    disposition: "delete",
    exportField: "searchHistory",
    note: "搜索历史；保留期任务按用户显式设置清理",
    merge: { mode: "move", note: "直接改归属" },
    export: { mode: "full", note: "搜索历史全量（上限与导入同源）" },
    import: { mode: "restore", note: "去重分批恢复，截断与续导如实申报" },
  },
  {
    id: "events",
    table: "events",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "eventsSummary",
    note: "行为事件；导出只给按 kind 的聚合，不给逐条明细",
    merge: { mode: "move", note: "直接改归属，画像随后由聚合重建" },
    export: { mode: "summary", note: "只导出按 kind 聚合，不导出逐条明细" },
    import: { mode: "ignore-declared", note: "聚合不可还原为逐条事件（会伪造行为），画像由真实事件重建" },
  },
  {
    id: "profile",
    table: "user_profiles",
    ownerColumns: ["user_id"],
    disposition: "delete",
    exportField: "profile",
    note: "画像",
    merge: { mode: "custom", note: "源画像删除，目标画像由合并后的事件刷新重建" },
    export: { mode: "full", note: "画像原文导出（用户可查看自己的画像）" },
    import: { mode: "ignore-declared", note: "派生数据，由 events 重建，不回写备份值" },
  },
  {
    id: "llmConfig",
    table: "user_llm_configs",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "llmConfig",
    note: "导出只保留非敏感字段，apiKeyEnc 不导出",
    merge: { mode: "custom", note: "目标已有配置保留目标的，否则接管源的" },
    export: { mode: "redacted", note: "只导出模型/地址等非敏感字段，apiKeyEnc 绝不导出" },
    import: { mode: "restore", note: "非敏感字段合并恢复，保留目标已有密钥；无密钥时申报 llmConfigNeedsKey" },
  },
  {
    id: "settings",
    table: "user_settings",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "settings",
    note: "个性化设置与保留期偏好",
    merge: { mode: "custom", note: "目标无则接管；双有时 cutoff 取晚、偏好目标优先合并" },
    export: { mode: "full", note: "设置全量" },
    import: { mode: "restore", note: "经 settingsPatchSchema 校验后恢复，失败申报原因" },
  },
  {
    id: "pluginReviews",
    table: "plugin_reviews",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "pluginReviews",
    note: "评价正文属于用户内容，注销后不得继续公开可见",
    merge: { mode: "custom", note: "保原 id 迁入；冲突保留目标评价，源票/举报改指目标 id，helpful_count/report_count 按行重算" },
    export: { mode: "full", note: "评价全量（含作者回复与有用数——用户有权看到自己评价的互动）" },
    import: { mode: "restore", note: "经 createPluginReview 重放（已安装门禁不绕过）；作者回复/有用数属他人互动不恢复，申报" },
  },
  {
    id: "pluginReviewHelpfulVotes",
    table: "plugin_review_helpful_votes",
    ownerColumns: ["identity"],
    disposition: "custom",
    exportField: "pluginReviewHelpfulVotes",
    note: "评价「有用」投票（P2-3）：票行是去重计数来源，删除前要扣减 plugin_reviews.helpful_count，见 deleteUserData",
    merge: { mode: "custom", note: "随 reviews 改指去重迁入，helpful_count 按票行重算" },
    export: { mode: "full", note: "本人投出的有用票全量（P1-3 补齐，原「不导出」作废）" },
    import: { mode: "restore", note: "评价存在才恢复票并重算计数；自投/重复/缺失分别申报" },
  },
  {
    id: "sessions",
    table: "sessions",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "会话令牌哈希；不导出",
    merge: { mode: "drop", note: "会话凭据绝不跨身份迁移；匿名来源无会话行，源行删除防孤儿" },
    export: { mode: "never-credential", note: "会话令牌哈希绝不导出" },
    import: { mode: "ignore-declared", note: "会话不可由备份恢复" },
  },
  {
    // better-auth P2 会话栈：以下四表单数命名，与上面复数 users/sessions（JWT 栈）并存。
    // 全部是可再生的会话/凭据数据，注销必须删净、不进导出包。
    id: "baSessions",
    table: "session",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "better-auth 会话表；注销必须删净，旧会话不能随账号残留",
    merge: { mode: "drop", note: "better-auth 会话绝不跨身份迁移；匿名来源无此行" },
    export: { mode: "never-credential", note: "会话数据绝不导出" },
    import: { mode: "ignore-declared", note: "会话不可由备份恢复" },
  },
  {
    id: "baAccounts",
    table: "account",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "better-auth 第三方账号/凭据（含 password 哈希）；注销必须删净",
    merge: { mode: "drop", note: "凭据行（含 password 哈希）绝不跨身份迁移" },
    export: { mode: "never-credential", note: "凭据绝不导出" },
    import: { mode: "ignore-declared", note: "凭据不可由备份恢复" },
  },
  {
    id: "baUserRow",
    table: "user",
    ownerColumns: ["id"],
    disposition: "custom",
    note: "better-auth 用户主表；按 id 删除行，级联删其 session/account；邮箱是登录标识但非归属列",
    merge: { mode: "drop", note: "账号主行即登录身份本身，不迁移；匿名来源无此行" },
    export: { mode: "never-credential", note: "账号主行含登录标识，不进导出包" },
    import: { mode: "ignore-declared", note: "账号身份由登录决定" },
  },
  {
    id: "baVerification",
    table: "verification",
    ownerColumns: ["identifier"],
    disposition: "delete",
    note: "better-auth 验证令牌（identifier 常为邮箱）；按标识删除，避免注销后残留可冒用令牌",
    merge: { mode: "drop", note: "验证令牌绝不跨身份迁移" },
    export: { mode: "never-credential", note: "验证令牌绝不导出" },
    import: { mode: "ignore-declared", note: "令牌不可由备份恢复" },
  },
  {
    id: "revokedUsers",
    table: "revoked_users",
    ownerColumns: ["user_id"],
    disposition: "retain",
    note: "整体吊销标记：用户级吊销兜底；注销后保留作墓碑，旧 JWT 凭此拒绝重建会话，不随注销删除。",
    merge: { mode: "drop", note: "吊销墓碑按账号生效，不随匿名合并迁移到目标账号" },
    export: { mode: "never-credential", note: "吊销标记不进导出包" },
    import: { mode: "ignore-declared", note: "吊销状态不可由备份恢复" },
  },
  {
    id: "authTokens",
    table: "auth_tokens",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "邮箱验证/密码重置一次性令牌哈希；注销后必须删净，避免残留令牌被冒用",
    merge: { mode: "drop", note: "一次性令牌绝不跨身份迁移" },
    export: { mode: "never-credential", note: "令牌哈希绝不导出" },
    import: { mode: "ignore-declared", note: "令牌不可由备份恢复" },
  },
  {
    id: "notifications",
    table: "notifications",
    ownerColumns: ["identity"],
    disposition: "delete",
    note: "站内通知",
    merge: { mode: "move", note: "别名解析后只按 canonical 读取，不改归属将永远读不到" },
    export: { mode: "never-machine", note: "系统投递的瞬时消息，非用户撰写内容，不进导出包" },
    import: { mode: "ignore-declared", note: "通知不恢复" },
  },
  {
    id: "sceneSubmissions",
    table: "scene_submissions",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "sceneSubmissions",
    note: "场景包 UGC 投稿（竞写批）：标题/说明/步骤都是用户原创内容；注销按 identity 精确删除",
    merge: { mode: "move", note: "投稿归属随合并迁入（合并来源是本人匿名身份，登录后应能找到自己的投稿）" },
    export: { mode: "full", note: "场景投稿全量（P1-3 补齐）" },
    import: { mode: "restore", note: "保原 id 直写，id 冲突跳过申报" },
  },
  {
    id: "sceneFavorites",
    table: "scene_favorites",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "sceneFavorites",
    note: "场景收藏（竞写批）：(identity, scene_id) 主键；可重建的轻数据，注销随删",
    merge: { mode: "dedupe-lww", dedupeKeys: ["scene_id"], updatedAtColumn: "created_at", note: "服务端行登录专属（匿名走 localStorage 前端回传），源行通常不存在；有行则按 scene_id 去重搬" },
    export: { mode: "full", note: "场景收藏全量（P1-3 补齐）" },
    import: { mode: "restore", note: "按 (identity, scene_id) 去重恢复" },
  },
  {
    id: "submissionOwners",
    table: "submission_owners",
    ownerColumns: ["identity"],
    disposition: "delete",
    exportField: "submissionOwners",
    note: "投稿私有归属；注销只清除映射，不修改公共站点",
    merge: { mode: "move", note: "审核通知与注销按 canonical 查归属，必须随合并走" },
    export: { mode: "full", note: "本人投稿过的站点 id 清单（站点本身是公共数据）" },
    import: { mode: "ignore-declared", note: "归属不可由备份自证（防冒领他人投稿），不恢复并申报" },
  },
  {
    id: "notificationOutbox",
    table: "notification_outbox",
    ownerColumns: ["identity"],
    disposition: "delete",
    // 不导出：这是投递队列（含重试次数、下次重试时间、上次错误），不是用户撰写的内容。
    // 但**必须删**：行里带着收件身份与错误详情，注销后残留等于泄漏。
    note: "外部渠道（邮件/推送）投递队列；不导出，但注销必须删净",
    merge: { mode: "move", note: "未投递队列随 canonical 走，否则邮件/推送发往旧地址" },
    export: { mode: "never-machine", note: "投递队列（含重试状态）不是用户内容" },
    import: { mode: "ignore-declared", note: "投递队列不恢复" },
  },
  {
    id: "apiTokens",
    table: "api_tokens",
    ownerColumns: ["owner_identity"],
    disposition: "delete",
    note: "个人令牌；注销后必须立刻失效，不能留到过期",
    merge: { mode: "drop", note: "个人令牌绝不跨身份迁移；匿名来源无令牌行" },
    export: { mode: "never-credential", note: "令牌绝不导出" },
    import: { mode: "ignore-declared", note: "令牌不可由备份恢复，须重新签发" },
  },
  {
    id: "llmUsage",
    table: "llm_usage",
    ownerColumns: ["identity"],
    disposition: "nullify",
    note: "保留用量聚合价值，抹掉身份（可逆性为零，等同匿名化）",
    merge: { mode: "move", note: "用量读路径按 identity 精确过滤，别名解析不聚合源行，必须搬迁保记账连续" },
    export: { mode: "never-machine", note: "用量计量属运营遥测，非用户内容；注销时匿名化保留聚合" },
    import: { mode: "ignore-declared", note: "用量不恢复" },
  },
  {
    id: "llmQuotaReservations",
    table: "llm_quota_reservations",
    ownerColumns: ["identity"],
    disposition: "delete",
    // 不导出：它不是「用户产生的内容」，而是额度闸门的在途占位（≤TTL 分钟）。
    // 即便不删，TTL 也会自己回收；登记的意义是注销这条路径不许留下带身份的行，
    // 也别让一个已经不存在的人继续占着当天的调用名额。
    note: "并发预留占位，不导出；按身份精确删除（残留本来也会在 TTL 内被回收）",
    merge: { mode: "move", note: "在途预留随身份走，保持额度记账连续（TTL 分钟级）" },
    export: { mode: "never-machine", note: "在途占位不是用户内容" },
    import: { mode: "ignore-declared", note: "预留不恢复" },
  },
  {
    id: "pluginInstalls",
    table: "plugin_installs",
    ownerColumns: ["identity"],
    disposition: "custom",
    exportField: "pluginInstalls",
    note: "删除前要扣减 plugins.install_count",
    merge: { mode: "custom", note: "复合主键去重 + install_count 守恒 + disabled_at 两路径保真（双活跃停用胜）" },
    export: { mode: "full", note: "安装记录全量（含已卸载/已停用状态）" },
    import: { mode: "restore", note: "活跃安装走正常安装路径（守恒计数，版本缺失跳过申报）；已卸载记录直写恢复" },
  },
  {
    id: "pluginStars",
    table: "plugin_stars",
    ownerColumns: ["identity"],
    disposition: "custom",
    exportField: "pluginStars",
    note: "删除前要扣减 plugins.star_count",
    merge: { mode: "custom", note: "复合主键去重 + star_count 守恒" },
    export: { mode: "full", note: "星标全量" },
    import: { mode: "restore", note: "幂等星标重放并守恒计数" },
  },
  {
    id: "pluginAuthorProfile",
    table: "plugin_author_profiles",
    ownerColumns: ["owner_key"],
    // owner_key 是身份的不可逆哈希（pluginOwnerKey），通用循环按 identity
    // 匹配恒 0 行；deleteUserData 显式按哈希删（P0-2 残留盘点）。
    disposition: "custom",
    exportField: "pluginAuthorProfile",
    note: "作者档案（D 批）：作者本人维护的公开资料；注销时随账号删除，作者页随之回到只有作品列表的状态",
    merge: { mode: "custom", note: "owner_key 是身份哈希，合并时重键到目标哈希；双有档案保留目标" },
    export: { mode: "full", note: "作者档案全量（P1-3 修复声明未发出的漂移）" },
    import: { mode: "restore", note: "经 upsertPluginAuthorProfile 恢复（校验同口径），失败申报" },
  },
  {
    id: "vault",
    table: "user_vault_sync",
    ownerColumns: ["user_id"],
    disposition: "custom",
    exportField: "vault",
    note: "默认金库 + `crdt:<id>` 行 + `workspaces:` 残留，三组分别删",
    merge: { mode: "custom", note: "E2EE 金库服务端无明文不合并，保留源密文交前端二选一" },
    export: { mode: "summary", note: "只导出版本元信息，密文绝不导出" },
    import: { mode: "ignore-declared", note: "密文不在备份内，金库经二选一流程恢复" },
  },
  {
    id: "importVault",
    table: "user_import_vault_sync",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "导入 E2EE 加密信封同步记录（密文，不导出）；注销时整行删除，云端备份随之消失",
    merge: { mode: "custom", note: "单行槽位（user_id 主键）不能直接 move：双有行按 updated_at LWW，败者活信封转存冲突快照；源墓碑不删目标活行，见 identity.ts" },
    export: { mode: "never-credential", note: "E2EE 密文信封（含 wrapped DEK）绝不进导出包；云端同步通道本身即备份，导出包带密文只添攻击面" },
    import: { mode: "ignore-declared", note: "信封不由备份恢复，经同步通道按 revision 拉取裁决" },
  },
  {
    id: "importVaultConflicts",
    table: "user_import_vault_conflict_snapshots",
    ownerColumns: ["user_id"],
    disposition: "delete",
    note: "导入同步冲突快照（密文信封副本，不导出）；注销时随主记录一并删除",
    merge: { mode: "move", note: "id 主键无冲突，直接改归属，快照随身份走保持可恢复" },
    export: { mode: "never-credential", note: "密文信封副本绝不进导出包（与 importVault 同口径）" },
    import: { mode: "ignore-declared", note: "冲突快照不由备份恢复" },
  },
  {
    id: "workspaces",
    table: "user_workspace_blobs",
    ownerColumns: ["user_id"],
    disposition: "key-prefix",
    exportField: "workspaces",
    note: "workspaces:<id> 与 ws_members:<id>:* 两类键",
    merge: { mode: "custom", note: "键内嵌身份需改写（workspaces:/ws_members: 前缀），目标已有保留目标" },
    export: { mode: "full", note: "工作区原始记录全量（含 updatedAt 供 LWW）" },
    import: { mode: "restore", note: "键改写到目标身份后按 updated_at 决胜负，不无条件覆盖" },
  },
  {
    id: "identityAliases",
    table: "identity_aliases",
    ownerColumns: ["alias", "canonical"],
    disposition: "custom",
    note: "双列归属：任一侧命中都要删",
    merge: { mode: "custom", note: "合并本身写入别名（source→target），旧标签页靠它解析" },
    export: { mode: "never-machine", note: "别名是身份解析机器数据" },
    import: { mode: "ignore-declared", note: "别名不可由备份恢复" },
  },
  {
    id: "identityMerges",
    table: "identity_merges",
    ownerColumns: ["source", "target"],
    disposition: "custom",
    note: "双列归属：合并记录任一侧命中都要删",
    merge: { mode: "custom", note: "合并本身写入合并记录（幂等凭据）" },
    export: { mode: "never-machine", note: "合并记录是机器数据" },
    import: { mode: "ignore-declared", note: "合并记录不可由备份恢复" },
  },
  {
    id: "userRow",
    table: "users",
    ownerColumns: ["id"],
    disposition: "custom",
    exportField: "user",
    note: "只删 canonical 形态（含 ':'），内置管理员 id 不含 ':'",
    merge: { mode: "custom", note: "源匿名无 users 行；目标账号行即登录身份，不动" },
    export: { mode: "full", note: "账号公开资料导出（不含密码哈希，getUser 已脱敏）" },
    import: { mode: "ignore-declared", note: "账号身份由登录决定，备份里的 user 行不回写" },
  },
  {
    // CRDT 编辑日志与默认金库同表（user_vault_sync 的 crdt:<id> 行），但数据
    // 性质不同：金库是 E2EE 密文（只导元信息），CRDT 日志是明文编辑记录
    // （自建分类/自定义站点），必须全量导出与恢复。注销时随 vault 域一并删。
    id: "crdt",
    table: "user_vault_sync",
    ownerColumns: ["user_id"],
    disposition: "custom",
    exportField: "crdt",
    note: "crdt:<id> 行：排版编辑日志；注销随 vault 域删除（deleteUserData 特例）",
    merge: { mode: "custom", note: "目标无 CRDT 日志时迁入源日志，避免登录后匿名自定义分类丢失" },
    export: { mode: "full", note: "编辑日志 payload 全量导出" },
    import: { mode: "restore", note: "按 updated_at 决胜负恢复，不无条件覆盖目标更新的日志" },
  },
  {
    // 评价举报去重记录（R4-7）：举报人身份 + 理由是治理审计的一部分，
    // 注销不删（retain）；但 review_id 引用评价，合并重建/改指评价时必须跟随，
    // 否则举报记录悬空、report_count 失真（P1-3 同型猎取）。
    id: "pluginReviewReports",
    table: "plugin_review_reports",
    ownerColumns: ["identity"],
    disposition: "retain",
    note: "治理数据：注销保留作审计；合并时随评价改指去重，report_count 按行重算",
    merge: { mode: "custom", note: "review_id 随评价改指、举报人改归属去重，report_count 按行重算" },
    export: { mode: "never-governance", note: "举报记录是治理审计，不进用户导出包" },
    import: { mode: "ignore-declared", note: "治理记录不可由备份伪造恢复" },
  },
  {
    // 插件举报去重记录：与评价举报同构（治理审计，注销保留）；
    // 合并时举报人改归属去重，plugins.report_count 按行重算。
    id: "pluginReports",
    table: "plugin_reports",
    ownerColumns: ["identity"],
    disposition: "retain",
    note: "治理数据：注销保留作审计；合并时改归属去重，report_count 按行重算",
    merge: { mode: "custom", note: "举报人改归属去重，plugins.report_count 按行重算" },
    export: { mode: "never-governance", note: "举报记录是治理审计，不进用户导出包" },
    import: { mode: "ignore-declared", note: "治理记录不可由备份伪造恢复" },
  },
  {
    id: "sceneGenerated",
    table: "scene_generated",
    ownerColumns: ["created_by"],
    disposition: "nullify",
    note: "AI 生成场景是公共内容，注销只抹生成者归属（created_by 置空），不删内容",
    merge: { mode: "move", note: "生成者归属随合并改指目标：归属留在源身份上，注销时按 canonical 抹不到，且会被匿名 TTL 清理误判为匿名行" },
    export: { mode: "never-machine", note: "AI 生成的公共内容本体（分享链接注销后仍可达，内容不因注销丢失），导出包不带公共内容；用户原创投稿走 sceneSubmissions 全量导出" },
    import: { mode: "ignore-declared", note: "公共内容不由备份恢复（原行仍在库中）" },
  },
  {
    id: "betterAuthBackfillLog",
    table: "_better_auth_backfill_log",
    ownerColumns: ["subject_id"],
    disposition: "custom",
    note: "BA 搬迁幂等日志：subject_id 为 users.id（凭据=裸 UUID），注销显式删，避免身份残留",
    merge: { mode: "drop", note: "搬迁幂等日志是机器状态，匿名来源无此行；源行删除不迁移（回滚凭据按 users.id 索引，跨身份迁移无意义）" },
    export: { mode: "never-machine", note: "搬迁日志不是用户内容" },
    import: { mode: "ignore-declared", note: "搬迁日志不可由备份恢复" },
  },
];

/**
 * 明确**不属于**单个用户的数据表：全局目录、机器遥测、治理日志等。
 * 放进白名单要写理由——否则「豁免」会变成默认选项。
 */
export const USER_DATA_EXEMPT_TABLES: readonly string[] = [
  "sites",
  "categories",
  "tags",
  "tag_aliases",
  "site_tags",
  "site_facets",
  "site_relations",
  "site_archives",
  // 站点截图采集登记（U-5）：机器采集遥测（采集时间/失败原因），与 health_checks
  // 同类——不含用户归属，注销无需处理；站点物理删除时随 purgeSite 一并删。
  "screenshot_captures",
  "collections",
  "collection_items",
  "health_checks",
  "audit_logs",
  // jobs（含 P14-B 的 plugin_audit 行与 dedupe_key 列）：系统治理/运维数据，
  // 无用户归属列。处置：注销不删（与账号无关）；终态行由 pruneJobs 7 天清理
  // 与 plugin_audit 的 50 条保留上限淘汰；merge/export 不适用（非用户资产）。
  "jobs",
  "idempotency",
  "embeddings",
  "system_states",
  "taxonomy_proposals",
  // plugins 是全站插件目录（公共数据）；但 owner_identity/owner_key 指向作者
  // 身份：身份合并时 identity.ts 把源作者的插件改归属到目标并重键 owner_key
  // （P1-3），否则合并后作者页与「我发布的」计数会丢。注销不删插件本身。
  "plugins",
  "plugin_versions",
  // plugin_reports / plugin_review_reports 已改为清单域（disposition=retain）：
  // 治理数据注销保留，但合并必须改指去重，豁免表无法表达合并策略（P1-3）。
  "plugin_events",
  // better-auth 回填回滚日志：迁移元信息（subject_id/account_id 是回滚锚点），
  // 不是用户数据；merge 不迁移、export 不导出，注销由 BA 删除路径按账号清理。
  "_better_auth_backfill_log",
  "short_links",
  // 远程插件订阅源（P14-C2 自 system_states Blob 拆表）：管理员配置的系统级
  // 订阅清单，无用户归属列；注销不删，merge/export 不适用（非用户资产）。
  "plugin_taps",
  "schema_migrations",
  "sqlite_sequence",
  // 全网热榜缓存与每日简报：全站公共内容（标题+链接+热度 / 按天组版），
  // 不含任何用户归属与个人数据，注销无需处理。
  "hotlist_entries",
  "hotlist_sources",
  "daily_briefs",
  // 站点纠错上报（升级第 10 条）：匿名公共反馈队列。source 是上报来源枚举
  // （site-detail / search），不是用户身份；contact 是可选自由文本，不与账号
  // 挂钩，注销无法按用户映射行；复核队列本身属于公共治理数据，不随注销删除。
  "site_reports",
  // 采集治理队列（2026-11-24 回归）：source 是采集来源枚举（sitemap/rss/page），
  // 不是用户身份；候选与任务属于公共采集流水线，注销账号无法也不应逐行删除。
  // crawl_sources 是运营登记的采集源配置（P1-2 线A 执行器开始真实写入），
  // 同属公共流水线、无用户归属列。
  "site_discovery_candidates",
  "crawl_tasks",
  // query→site CTR 聚合（P1-1 1e）：只有归一化查询词与衰减计数，不存 identity、
  // 无用户归属列；聚合行无法映射回单个用户，注销无需处理（原始事件在 events 域内删除）。
  "query_site_ctr",
  // 死链修复提案（P1-2 线C）：按 site_id 归属的治理数据（与 health_checks
  // 同类），resolved_by 只是裁决者标识的审计字段；站点物理删除时由
  // purgeSite 按 site_id 级联清理，不随账号注销处理。
  "site_healing_proposals",
  // 采集审核治理（P0-2 残留盘点补登记）：AI/人工审核决策、金标标注与分配、
  // 模型评估、采集源配置均属运营治理数据；annotator_id/actor 是运营者标识，
  // 与 plugin_reports 同口径随治理留存，不随普通账号注销删除。
  "crawl_ai_moderation_decisions",
  "crawl_moderation_gold_cases",
  "crawl_moderation_gold_annotations",
  "crawl_moderation_gold_assignments",
  "crawl_moderation_model_evaluations",
  "crawl_sources",
  // 快讯（P0-2 残留盘点补登记）：news_items 冻结 Schema 无归属列，投稿者
  // 落 audit_logs（治理留存）；条目本身是待审公共内容，注销不逐行删除。
  "news_items",
  // 投稿复核结论（治理数据，无复核人身份列）与全局目录/遥测/迁移表。
  "submission_reviews",
  "site_radar",
  "site_id_aliases",
  "plugin_embeddings",
  "video_categories",
  "video_items",
  "video_replacements",
  "llm_model_prices",
  "data_version",
  "_schema_migrations",
  "migration_failures",
];

/** 注销时走通用精确删除的表（custom/key-prefix/nullify 由 deleteUserData 单独处理） */
export function genericDeleteDomains(): readonly UserDataDomain[] {
  return USER_DATA_DOMAINS.filter((d) => d.disposition === "delete" && d.ownerColumns.length === 1);
}

// 该表是否在用户数据清单里登记过（可删域或豁免表）
export function isRegisteredUserTable(table: string): boolean {
  return (
    USER_DATA_DOMAINS.some((d) => d.table === table) ||
    USER_DATA_EXEMPT_TABLES.includes(table)
  );
}
