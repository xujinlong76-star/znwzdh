/**
 * 2026-12-02 分类树结构调整迁移数据：114 站的类别迁移清单。
 *
 * 来源：分类深审报告 §4.3 提案（William 点选「拆胖叶+新建叶+清空根」），
 * 逐站按实际功能判定（判定清单见 docs/SITE-CATEGORY-TREE-2026-12-02.md）。
 * 迁移以 URL + 原分类双守卫执行：站不在原分类（已被别线改过/软删）即跳过，
 * 绝不覆盖同期改动。实况库已于 2026-12-02 先行落地同一清单，迁移在实况重跑时
 * 全部守卫不命中、零改动。
 */

export interface CategoryMovePair {
  /** 原分类 slug */
  from: string;
  /** 目标新叶 slug */
  to: string;
  /** 待迁移站点 URL（与 sites.url 精确相等才迁） */
  urls: readonly string[];
}

export const CATEGORY_TREE_MOVE_PAIRS: readonly CategoryMovePair[] = [
  {
    "from": "ai-writing-office",
    "to": "ai-ppt",
    "urls": [
      "https://zhiwen.xfyun.cn",
      "https://tome.app",
      "https://www.beautiful.ai",
      "https://www.designkit.com/ppt",
      "https://gamma.app/",
      "https://www.kimi.com/slides",
      "https://ppt.quark.cn/",
      "https://www.2dogppt.com/",
      "https://www.islide.cc/",
      "https://www.aippt.cn/",
      "https://www.presentations.ai/",
      "https://www.decktopus.com/",
      "https://www.designkit.cn/ppt",
      "https://bigppt.cn/",
      "https://www.chat-ppt.com/",
      "https://pptgo.cn/",
      "https://chroniclehq.com/",
      "https://www.powerpresent.ai/",
      "https://1dppt.com/",
      "https://www.slidesai.io/zh",
      "https://www.auxi.ai/",
      "https://www.cappt.cc/",
      "https://www.miaopian.cn/",
      "https://www.gaippt.com/",
      "https://www.mindshow.vip/",
      "https://www.voxdeck.ai/",
      "https://classppt.cn/",
      "https://www.narraland.com/",
      "https://pi.deepvinci.tech/",
      "https://docmee.cn/zh",
      "https://10sppt.com/pptx/",
      "https://www.chatba.com/",
      "https://pitch.com",
      "https://plusai.com",
      "https://www.magicslides.app"
    ]
  },
  {
    "from": "agents-and-automation",
    "to": "crm-and-enterprise-management",
    "urls": [
      "https://lightfield.com/"
    ]
  },
  {
    "from": "email-newsletter",
    "to": "crm-and-enterprise-management",
    "urls": [
      "https://www.hubspot.com/"
    ]
  },
  {
    "from": "forms-and-surveys",
    "to": "crm-and-enterprise-management",
    "urls": [
      "https://www.mikecrm.com/"
    ]
  },
  {
    "from": "office-suites",
    "to": "crm-and-enterprise-management",
    "urls": [
      "https://dynamics.microsoft.com/",
      "https://www.netsuite.com/",
      "https://www.freshworks.com/",
      "https://www.pipedrive.com/",
      "https://monday.com/crm",
      "https://www.odoo.com/"
    ]
  },
  {
    "from": "private-community",
    "to": "crm-and-enterprise-management",
    "urls": [
      "https://www.fxiaoke.com/",
      "https://www.xiaoshouyi.com/",
      "https://www.salesforce.com/",
      "https://www.zoho.com/crm/",
      "https://www.freshworks.com/freshdesk",
      "https://www.zendesk.com/",
      "https://www.intercom.com/",
      "https://crisp.chat/en",
      "https://www.helpscout.com"
    ]
  },
  {
    "from": "tax-and-invoicing",
    "to": "crm-and-enterprise-management",
    "urls": [
      "https://www.yonyou.com/",
      "https://www.kingdee.com/"
    ]
  },
  {
    "from": "coding-utilities",
    "to": "home-media-and-self-hosted",
    "urls": [
      "https://immich.app/"
    ]
  },
  {
    "from": "long-video",
    "to": "home-media-and-self-hosted",
    "urls": [
      "https://jellyfin.org/",
      "https://www.plex.tv/",
      "https://emby.media/",
      "https://kodi.tv/",
      "https://github.com/Radarr/Radarr",
      "https://github.com/Sonarr/Sonarr",
      "https://github.com/jellyfin/jellyfin-vue",
      "https://github.com/StashApp/stash"
    ]
  },
  {
    "from": "music",
    "to": "home-media-and-self-hosted",
    "urls": [
      "https://navidrome.org/",
      "https://www.subsonic.org/",
      "https://airsonic.github.io/",
      "https://mopidy.com/",
      "https://volumio.com/",
      "https://moodeaudio.org/",
      "https://www.feishubee.com/",
      "https://beets.io/"
    ]
  },
  {
    "from": "podcast-and-audiobooks",
    "to": "home-media-and-self-hosted",
    "urls": [
      "https://www.audiobookshelf.org/",
      "https://github.com/advplyr/audiobookshelf-app",
      "https://podgrab.alext.net/"
    ]
  },
  {
    "from": "agents-and-automation",
    "to": "mcp-ecosystem",
    "urls": [
      "https://modelcontextprotocol.io/",
      "https://smithery.ai/",
      "https://pulsemcp.com/",
      "https://mcp.so/",
      "https://glama.ai/mcp/servers",
      "https://github.com/modelcontextprotocol/servers",
      "https://github.com/wong2/awesome-mcp-servers",
      "https://github.com/punkpeye/awesome-mcp-servers",
      "https://github.com/modelcontextprotocol/servers/tree/main/src/puppeteer",
      "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
      "https://github.com/modelcontextprotocol/typescript-sdk",
      "https://github.com/modelcontextprotocol/python-sdk",
      "https://github.com/modelcontextprotocol/kotlin-sdk",
      "https://github.com/metoro-io/mcp-golang",
      "https://github.com/modelcontextprotocol/rust-sdk",
      "https://pypi.org/project/mcp/",
      "https://www.npmjs.com/package/@modelcontextprotocol/sdk",
      "https://crates.io/crates/mcp",
      "https://github.com/modelcontextprotocol/create-typescript-server",
      "https://github.com/modelcontextprotocol/create-python-server"
    ]
  },
  {
    "from": "ai-coding-assistant",
    "to": "mcp-ecosystem",
    "urls": [
      "https://github.com/RooVetGit/Roo-Code-MCP"
    ]
  },
  {
    "from": "api-design-and-governance",
    "to": "mcp-ecosystem",
    "urls": [
      "https://spec.modelcontextprotocol.io/"
    ]
  },
  {
    "from": "api-inspection",
    "to": "mcp-ecosystem",
    "urls": [
      "https://github.com/modelcontextprotocol/inspector"
    ]
  },
  {
    "from": "cheatsheets",
    "to": "mcp-ecosystem",
    "urls": [
      "https://github.com/wong2/mcp-cli"
    ]
  },
  {
    "from": "databases-and-storage",
    "to": "mcp-ecosystem",
    "urls": [
      "https://github.com/modelcontextprotocol/servers/tree/main/src/postgres",
      "https://github.com/modelcontextprotocol/servers/tree/main/src/sqlite",
      "https://github.com/designcomputer/mysql_mcp_server",
      "https://github.com/redis/mcp-redis",
      "https://neon.tech/docs/ai/mcp"
    ]
  },
  {
    "from": "gateway-and-traffic",
    "to": "mcp-ecosystem",
    "urls": [
      "https://github.com/cloudflare/mcp-server-cloudflare"
    ]
  },
  {
    "from": "vector-db-and-rag",
    "to": "mcp-ecosystem",
    "urls": [
      "https://github.com/qdrant/mcp-server-qdrant",
      "https://github.com/chroma-core/chroma-mcp",
      "https://github.com/weaviate/weaviate-mcp",
      "https://github.com/milvus-io/milvus-mcp-server",
      "https://github.com/lancedb/lancedb-mcp-server",
      "https://github.com/run-llama/mcp-server-llamaindex",
      "https://github.com/deepset-ai/haystack-mcp",
      "https://github.com/dify-ai/dify-mcp",
      "https://github.com/unstructured-io/unstructured-mcp"
    ]
  }
];

/** 待删除的 5 个空根 slug（删前逐个复核 0 子类 0 引用，有引用则跳过不删）。 */
export const CATEGORY_TREE_REMOVED_ROOT_SLUGS: readonly string[] = [
  "devops-and-security",
  "data-and-analytics",
  "academic-research",
  "public-services",
  "gaming-and-esports",
];
