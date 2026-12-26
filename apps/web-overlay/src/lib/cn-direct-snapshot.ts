/**
 * 国内可用性承接页数据快照（生成文件，勿手改）。
 *
 * 生成：node scripts/generate-cn-direct-snapshot.mjs
 * 来源：@navhub/core 的 CURATED_TOOL_FACTS（tool-facts 事实层）。
 * 只含承接页需要的字段：全部条目的 cnAvailability 信封，及 direct
 * 条目的价格/免费额度/起步价/商用/中文信封。
 *
 * 为什么快照而不是直接 import @navhub/core：web 生产镜像只含 overlay、
 * 不含 packages/core（Dockerfile.web 只拷 packages/core/package.json，
 * 其 exports 指向的 ./src/index.ts 在镜像里不存在）。运行时 import
 * @navhub/core 会让 docker build 在 Turbopack 阶段报
 * "Module not found: Can't resolve '@navhub/core'"（2026-11-30 实测）。
 * 漂移守卫：test/cn-direct.test.ts 逐项核对快照与 core 一致。
 */
export interface CnFactEnvelope<T> {
  value: T | null
  status: 'verified' | 'pending' | 'unavailable'
  sourceUrl: string | null
  sourceType: string | null
  verifiedAt: string | null
  note: string | null
}

export interface CnDirectStartingPrice {
  amountMinor: number
  currency: string
  period: 'month' | 'year' | 'one_time'
  basis: string
  promo?: boolean
}

export interface CnDirectSnapshotEntry {
  key: string
  name: string
  cnAvailability: CnFactEnvelope<string>
  pricingModel?: CnFactEnvelope<string>
  freeQuota?: CnFactEnvelope<string>
  startingPrice?: CnFactEnvelope<CnDirectStartingPrice>
  commercialUse?: CnFactEnvelope<string>
  chineseSupport?: CnFactEnvelope<string>
}

/** cnAvailability 新鲜度 TTL（天），与 core TOOL_FACT_TTL_DAYS 同源生成。 */
export const CN_AVAILABILITY_TTL_DAYS = 30

/** 呈现层字段新鲜度 TTL（天），与 core TOOL_FACT_TTL_DAYS 同源生成。 */
export const CN_FACT_TTL_DAYS = {"pricingModel":30,"freeQuota":30,"startingPrice":30,"commercialUse":30,"chineseSupport":90} as const

/** 促销起步价 TTL（天），与 core PROMO_PRICE_TTL_DAYS 同源生成。 */
export const CN_PROMO_PRICE_TTL_DAYS = 7

export const CN_DIRECT_SNAPSHOT: readonly CnDirectSnapshotEntry[] = [
  {
    "key": "opus.pro",
    "name": "OpusClip",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "veed.io",
    "name": "VEED",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网明示价格随地区变化，可用地区清单未声明"
    }
  },
  {
    "key": "synthesia.io",
    "name": "Synthesia",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "pictory.ai",
    "name": "Pictory",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "invideo.io",
    "name": "InVideo",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "条款称免费功能可能仅在部分地区/限时提供，可用地区清单未声明"
    }
  },
  {
    "key": "captions.ai",
    "name": "Captions",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "可用地区清单官网未声明，不推断直连"
    }
  },
  {
    "key": "descript.com",
    "name": "Descript",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "pika.art",
    "name": "Pika",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "d-id.com",
    "name": "D-ID",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "vidu.com",
    "name": "Vidu",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区清单，不推断直连"
    }
  },
  {
    "key": "klingai.com",
    "name": "可灵AI",
    "cnAvailability": {
      "value": "direct",
      "status": "verified",
      "sourceUrl": "https://apps.apple.com/cn/app/%E5%8F%AF%E7%81%B5ai-ai%E5%9B%BE%E7%89%87-%E8%A7%86%E9%A2%91%E5%88%9B%E4%BD%9C%E5%B7%A5%E5%85%B7/id6670396916",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": "中国区 App Store 可下载（提供者北京快手科技有限公司、0 CNY、简体中文），国内站 klingai.com 人民币会员口径；证据层级为官方渠道上架+国内站销售，其他地区官网未公布，不推导功能完整度"
    },
    "pricingModel": {
      "value": "会员订阅+灵感值：黄金/铂金/钻石/黑钻等档，连续包年/包季/包月",
      "status": "verified",
      "sourceUrl": "https://klingai.com/app/membership",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-16",
      "note": null
    },
    "freeQuota": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "会员页对比表有「每日免费灵感值」行，非会员列数值核验时未完整呈现，不写数额"
    },
    "startingPrice": {
      "value": {
        "amountMinor": 5800,
        "currency": "CNY",
        "period": "month",
        "basis": "黄金会员续费价 ¥58/月（试用7天后自动续费、首月 ¥46、首购优惠仅1次），660 灵感值/月"
      },
      "status": "verified",
      "sourceUrl": "https://klingai.com/app/membership",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-16",
      "note": null
    },
    "commercialUse": {
      "value": "paid_only",
      "status": "verified",
      "sourceUrl": "https://klingai.com/app/membership",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-16",
      "note": "会员权益列「生成内容可商用」；非会员商用范围所查页未明示。据官网、以原文为准"
    },
    "chineseSupport": {
      "value": "官网中文会员页与中文用户政策页",
      "status": "verified",
      "sourceUrl": "https://klingai.com/docs/user-policy",
      "sourceType": "official_terms",
      "verifiedAt": "2026-12-16",
      "note": null
    }
  },
  {
    "key": "jimeng.jianying.com",
    "name": "即梦AI",
    "cnAvailability": {
      "value": "direct",
      "status": "verified",
      "sourceUrl": "https://apps.apple.com/cn/app/%E5%8D%B3%E6%A2%A6ai-%E6%8A%96%E9%9F%B3%E6%97%97%E4%B8%8Bai%E5%9B%BE%E7%89%87%E5%92%8C%E8%A7%86%E9%A2%91%E5%B7%A5%E5%85%B7/id6503676563",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": "中国区 App Store 可下载（提供者深圳市脸萌科技有限公司、免费+人民币内购、简体中文），国内站 jimeng.jianying.com 人民币会员口径；证据层级为官方渠道上架+国内站销售，其他地区官网未公布"
    },
    "pricingModel": {
      "value": "会员订阅+积分：基础会员含每月 725 积分（活动页口径）",
      "status": "verified",
      "sourceUrl": "https://jimeng.jianying.com/tools/jimeng-monthly-membership",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-16",
      "note": null
    },
    "freeQuota": {
      "value": "提供免费试用积分，具体数量因账号和地区而异（官网 FAQ）；新客任务最高 235 积分为 14 天活动口径，非长期额度",
      "status": "verified",
      "sourceUrl": "https://jimeng.jianying.com/tools/seedance-2-0",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-16",
      "note": null
    },
    "startingPrice": {
      "value": {
        "amountMinor": 3300,
        "currency": "CNY",
        "period": "month",
        "basis": "基础会员连续包月首月活动价 ¥33（低至4.8折、可随时取消）；续费价活动页未完整呈现，下单前以结算页为准",
        "promo": true
      },
      "status": "verified",
      "sourceUrl": "https://jimeng.jianying.com/tools/jimeng-monthly-membership",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-16",
      "note": null
    },
    "commercialUse": {
      "value": "allowed",
      "status": "verified",
      "sourceUrl": "https://jimeng.jianying.com/tools/seedance-2-0",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-16",
      "note": "官网 FAQ：遵守服务协议及适用规则前提下可用于商品展示、品牌广告和商业内容创作；参考图片/音乐/肖像/商标等素材须自有权利或取得授权。据官网、以原文为准"
    },
    "chineseSupport": {
      "value": "官网中文产品页，含中文提示词示例",
      "status": "verified",
      "sourceUrl": "https://jimeng.jianying.com/tools/seedance-2-0",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-16",
      "note": null
    }
  },
  {
    "key": "pixverse.ai",
    "name": "PixVerse",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区清单，不推断直连"
    }
  },
  {
    "key": "runwayml.com",
    "name": "Runway",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "lumalabs.ai",
    "name": "Luma",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "hailuoai.video",
    "name": "Hailuo AI",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "本条目为国际站 hailuoai.video，官网未声明可用地区；国内版海螺AI为另一入口（中国区 App Store id6742046771、hailuoai.com），账号/价格口径不混用，不推断国际站直连"
    }
  },
  {
    "key": "capcut.com",
    "name": "CapCut",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网称计划可用性随地区/平台变化，可用地区清单未声明"
    }
  },
  {
    "key": "heygen.com",
    "name": "HeyGen",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "krea.ai",
    "name": "Krea",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "magnific.com",
    "name": "Magnific (formerly Freepik)",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "filmora.wondershare.com",
    "name": "Wondershare Filmora",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未声明可用地区，不推断直连"
    }
  },
  {
    "key": "create.wan.video",
    "name": "通义万相 Wan（国际站）",
    "cnAvailability": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "国际站未声明可用地区；国内站为另一入口，账号/支付口径未核，不推断"
    }
  },
  {
    "key": "bcut.bilibili.cn",
    "name": "必剪",
    "cnAvailability": {
      "value": "direct",
      "status": "verified",
      "sourceUrl": "https://apps.apple.com/cn/app/id1299589486",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": "中国区 App Store 可下载、官网 .cn 域名并公示 ICP 备案；其他地区官网未公布"
    },
    "pricingModel": {
      "value": "免费下载（iOS/Android/Windows/macOS）；官网未列付费档或会员价",
      "status": "verified",
      "sourceUrl": "https://bcut.bilibili.cn",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": null
    },
    "freeQuota": {
      "value": "中国区 App Store 标免费（0 CNY），未列 App 内购买；官网未公布额度数字",
      "status": "verified",
      "sourceUrl": "https://apps.apple.com/cn/app/id1299589486",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": null
    },
    "startingPrice": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未公布付费档价格，不填 0 冒充起步价"
    },
    "commercialUse": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网与商店页未公布模板/音乐/字体等素材商用授权，免费下载不等于素材可商用"
    },
    "chineseSupport": {
      "value": "简体中文和繁体中文（App Store 语言栏）",
      "status": "verified",
      "sourceUrl": "https://apps.apple.com/cn/app/id1299589486",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": null
    }
  },
  {
    "key": "aigc.baidu.com",
    "name": "度加创作工具",
    "cnAvailability": {
      "value": "direct",
      "status": "verified",
      "sourceUrl": "https://aigc.baidu.com/agreement",
      "sourceType": "official_terms",
      "verifiedAt": "2026-12-17",
      "note": "协议适用中国法律、功能需登录百度账号；大陆以外可用范围官网未公布"
    },
    "pricingModel": {
      "value": "部分服务免费+积分消耗制（任务免费领积分/付费购买积分包）",
      "status": "verified",
      "sourceUrl": "https://aigc.baidu.com/agreement",
      "sourceType": "official_terms",
      "verifiedAt": "2026-12-17",
      "note": "Web 端具体积分包价格官网公开页未公布；App 内购买为另一口径不混用"
    },
    "freeQuota": {
      "value": "可通过任务免费领积分；免费积分数额官网公开页未公布",
      "status": "verified",
      "sourceUrl": "https://aigc.baidu.com/agreement",
      "sourceType": "official_terms",
      "verifiedAt": "2026-12-17",
      "note": null
    },
    "startingPrice": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "Web 端积分包价格官网未公布，不以 App 内购买价冒充"
    },
    "commercialUse": {
      "value": "separate_license",
      "status": "verified",
      "sourceUrl": "https://aigc.baidu.com/agreement",
      "sourceType": "official_terms",
      "verifiedAt": "2026-12-17",
      "note": "协议以非商业目的使用为限，商业活动须百度事先书面授权；生成内容商用边界据协议原文、以原文为准"
    },
    "chineseSupport": {
      "value": "简体中文（App Store 语言栏含简体中文和英语，官网与协议为中文）",
      "status": "verified",
      "sourceUrl": "https://aigc.baidu.com",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": null
    }
  },
  {
    "key": "bigmodel.cn",
    "name": "智谱清影（智谱AI开放平台）",
    "cnAvailability": {
      "value": "direct",
      "status": "verified",
      "sourceUrl": "https://docs.bigmodel.cn/cn/terms/user-agreement",
      "sourceType": "official_terms",
      "verifiedAt": "2026-12-17",
      "note": "协议主体为北京智谱华章科技股份有限公司、国内站 bigmodel.cn；大陆以外可用范围官网未公布"
    },
    "pricingModel": {
      "value": "API按量计费、视频按次：CogVideoX-2 0.5元/次、CogVideoX-3 1元/次",
      "status": "verified",
      "sourceUrl": "https://docs.bigmodel.cn/cn/guide/start/pricing",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-17",
      "note": null
    },
    "freeQuota": {
      "value": "CogVideoX-Flash 视频生成免费；额度上限/并发官网定价页未公布",
      "status": "verified",
      "sourceUrl": "https://docs.bigmodel.cn/cn/guide/start/pricing",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-17",
      "note": null
    },
    "startingPrice": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "API按次计费（最低0.5元/次）与月/年/买断周期枚举冲突，不冒充订阅起步价；单价见 pricingModel"
    },
    "commercialUse": {
      "value": "paid_only",
      "status": "verified",
      "sourceUrl": "https://docs.bigmodel.cn/cn/terms/user-agreement",
      "sourceType": "official_terms",
      "verifiedAt": "2026-12-17",
      "note": "非付费功能仅限非商业个人研究学习，付费功能支付对价后按授权商用；免费 CogVideoX-Flash 生成不可商用。据协议原文、以原文为准"
    },
    "chineseSupport": {
      "value": "官网文档/定价/协议均为中文",
      "status": "verified",
      "sourceUrl": "https://docs.bigmodel.cn/cn/guide/start/pricing",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-17",
      "note": null
    }
  },
  {
    "key": "tongyi.aliyun.com",
    "name": "通义万相（百炼API）",
    "cnAvailability": {
      "value": "direct",
      "status": "verified",
      "sourceUrl": "https://help.aliyun.com/en/model-studio/wan2-5-t2v",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-17",
      "note": "官网点名 China (Beijing) 地域定价；其他地区口径未核"
    },
    "pricingModel": {
      "value": "百炼API按量计费、按视频秒数×分辨率：wan2.5-t2v-preview 中国（北京）480P 0.3元/秒、720P 0.6元/秒、1080P 1元/秒（该模型口径，非全系列最低价断言）",
      "status": "verified",
      "sourceUrl": "https://help.aliyun.com/en/model-studio/wan2-5-t2v",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-17",
      "note": "消费端 tongyi.aliyun.com/wanxiang 定价未读到，不混用；与国际站 create.wan.video 为不同入口"
    },
    "freeQuota": {
      "value": "首次开通百炼发放各模型新人免费额度，有效期90天、仅华北2（北京）地域、需实名；当前 Wan 具体免费秒数官网未保证",
      "status": "verified",
      "sourceUrl": "https://help.aliyun.com/zh/model-studio/new-free-quota",
      "sourceType": "official_help",
      "verifiedAt": "2026-12-17",
      "note": null
    },
    "startingPrice": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "API按秒计费与月/年/买断周期枚举冲突，不冒充订阅起步价；单价见 pricingModel"
    },
    "commercialUse": {
      "value": "allowed",
      "status": "verified",
      "sourceUrl": "https://terms.alicdn.com/legal-agreement/terms/common_platform_service/20230728213935489/20230728213935489.html",
      "sourceType": "official_terms",
      "verifiedAt": "2026-12-17",
      "note": "合成内容知识产权归用户，对外商业化须自担评估并确保输入输出合法；禁转售模型或用输出训练竞品。据协议原文、以原文为准"
    },
    "chineseSupport": {
      "value": "官网中文帮助页（百炼免费额度页）",
      "status": "verified",
      "sourceUrl": "https://help.aliyun.com/zh/model-studio/new-free-quota",
      "sourceType": "official_help",
      "verifiedAt": "2026-12-17",
      "note": null
    }
  },
  {
    "key": "capcut.cn",
    "name": "剪映（国内版）",
    "cnAvailability": {
      "value": "direct",
      "status": "verified",
      "sourceUrl": "https://www.capcut.cn/",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": "素材许可限中国大陆地区合法使用、主体为深圳市脸萌科技有限公司；大陆以外官网未公布"
    },
    "pricingModel": {
      "value": "免费基础+会员订阅（VIP/SVIP/AI Ultra，连续包月/包年）+云盘包+积分；具体收费以购买界面标价为准",
      "status": "verified",
      "sourceUrl": "https://www.capcut.cn/",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": "证据为国内版官网与会员协议；与 CapCut 国际版 capcut.com 为不同条目，不合并"
    },
    "freeQuota": {
      "value": "普通账号有免费云空间，容量以产品界面公示为准；免费AI额度官网未公布",
      "status": "verified",
      "sourceUrl": "https://www.capcut.cn/",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": null
    },
    "startingPrice": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "官网未公布会员金额、协议称以购买界面标价为准，不以第三方价格填充，待客户端购买页实测"
    },
    "commercialUse": {
      "value": "separate_license",
      "status": "verified",
      "sourceUrl": "https://sf1-cdn-tos.douyinstatic.com/obj/ies-hotsoon-draft/vco/f72e9cd9-cc19-4db7-ba74-0794833ce854.html",
      "sourceType": "official_terms",
      "verifiedAt": "2026-12-17",
      "note": "未标记素材仅个人非商业，带商业/商用标记素材才授有限商业用途，混合使用按最小授权。据素材许可原文、以原文为准"
    },
    "chineseSupport": {
      "value": "中文官网",
      "status": "verified",
      "sourceUrl": "https://www.capcut.cn/",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": null
    }
  },
  {
    "key": "hailuoai.com",
    "name": "海螺AI（国内版）",
    "cnAvailability": {
      "value": "direct",
      "status": "verified",
      "sourceUrl": "https://apps.apple.com/cn/app/%E6%B5%B7%E8%9E%BAai-%E8%A7%86%E9%A2%91%E5%88%9C%E4%BD%9C%E5%B7%A5%E5%85%B7/id6742046771",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": "中国区 App Store 正式上架（提供者上海极智无界科技有限公司、人民币内购），用户协议主体同为该公司、签订地上海市徐汇区、适用中华人民共和国法律；证据层级为官方渠道上架+国内主体协议，不证明所有网络环境连通性"
    },
    "pricingModel": {
      "value": "免费服务+付费订阅会员（基础/标准/尊享等）+贝壳积分包内购；订阅贝壳按月发放、每次有效期一个月",
      "status": "verified",
      "sourceUrl": "https://hailuoai.com/video/doc/zh/payment-policy.html",
      "sourceType": "official_terms",
      "verifiedAt": "2026-12-17",
      "note": "证据为国内版付费服务协议与中国区 App Store；与国际站 hailuoai.video 为不同条目，不合并"
    },
    "freeQuota": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "有免费服务（用户协议2.5），免费贝壳数/额度只在 JS 定价页或登录后展示，未取得官网原文，不采信第三方说法"
    },
    "startingPrice": {
      "value": {
        "amountMinor": 6500,
        "currency": "CNY",
        "period": "month",
        "basis": "基础会员-月度 ¥65.00 为中国区 iOS 内购口径（年度 ¥619.00）；hailuoai.com 网页端会员价未取得官网原文，网页价与 iOS 价是否一致未核，下单前以结算页为准"
      },
      "status": "verified",
      "sourceUrl": "https://apps.apple.com/cn/app/%E6%B5%B7%E8%9E%BAai-%E8%A7%86%E9%A2%91%E5%88%9C%E4%BD%9C%E5%B7%A5%E5%85%B7/id6742046771",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": null
    },
    "commercialUse": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "国内版协议未见「付费可商用」明示：使用许可为个人非商业、输出权益归用户两口径并存，商用授权范围无法由原文确证，不移植国际站口径"
    },
    "chineseSupport": {
      "value": "简体中文、繁体中文、英语（App Store 语言栏）；官网与协议为中文",
      "status": "verified",
      "sourceUrl": "https://apps.apple.com/cn/app/%E6%B5%B7%E8%9E%BAai-%E8%A7%86%E9%A2%91%E5%88%9C%E4%BD%9C%E5%B7%A5%E5%85%B7/id6742046771",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": null
    }
  },
  {
    "key": "vidu.cn",
    "name": "Vidu（国内版）",
    "cnAvailability": {
      "value": "direct",
      "status": "verified",
      "sourceUrl": "https://platform.vidu.cn/vidu-stream/doc/user-policy",
      "sourceType": "official_terms",
      "verifiedAt": "2026-12-17",
      "note": "国内域名 vidu.cn 门户+开放平台协议主体北京生成无界科技有限公司+实名手机号/身份证注册+适用中华人民共和国大陆地区法律；证据范围为面向大陆的官方服务入口，大陆网络直连可达性与人民币支付通道未实测、官网原文未取得"
    },
    "pricingModel": {
      "value": "套餐制（个人版/企业版）；具体档位、积分与月/年付口径官网定价页正文未取得，不写 freemium/订阅+积分",
      "status": "verified",
      "sourceUrl": "https://www.vidu.cn",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": "证据为 vidu.cn 官网首页；与 vidu.com 海外站美元定价为不同口径，不混用"
    },
    "freeQuota": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "国内站免费积分/赠送额度无官网原文（定价页 JS 渲染未取得正文），第三方说法冲突且多源自 vidu.com 口径，不填充"
    },
    "startingPrice": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "国内站档位金额/币种/周期待官网定价页原文；第三方转述数字不作证据，开放平台 API 积分单价不误作 C 端起价"
    },
    "commercialUse": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "C 端免费/付费档商用权益未取得官网原文；开放平台 API 协议「可为商业目的使用」仅覆盖 API 口径，不平移 C 端，不借 vidu.com 条款"
    },
    "chineseSupport": {
      "value": "中文官网界面、中文开放平台文档与协议、微信群入口；中文客服与中文提示词理解官网未明示",
      "status": "verified",
      "sourceUrl": "https://www.vidu.cn",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": null
    }
  },
  {
    "key": "hunyuan.tencent.com",
    "name": "腾讯混元",
    "cnAvailability": {
      "value": "direct",
      "status": "verified",
      "sourceUrl": "https://hunyuan.tencent.com",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": "国内官方中文站+腾讯云人民币计费+文档版权主体腾讯云计算（北京）有限责任公司+算法备案公示；仅证明大陆官方入口与人民币 API 售卖口径，不保证每个模型/地域均可开通"
    },
    "pricingModel": {
      "value": "腾讯云 API 按量付费（后付费日结+预付费资源包）：原平台生文刊例 Hunyuan-a13b 输入0.5元、输出2元/百万tokens，生图后付费0.5元/张（示例口径）；新购已迁移 TokenHub，现价待官方页复核",
      "status": "verified",
      "sourceUrl": "https://main.qcloudimg.com/raw/document/product/pdf/1729_105924_cn.pdf",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-17",
      "note": "hunyuan.tencent.com 为模型家族展示站、无消费者订阅价，本条按混元大模型+腾讯云 API 接入口径；不混混元AI视频独立站与开源权重许可证口径"
    },
    "freeQuota": {
      "value": "首次开通一次性免费资源包（有效期1年）：生文指定模型共享100万tokens、Hunyuan-embedding 另100万tokens；混元生图50次、文生图轻量版50次；开通需腾讯云实名认证",
      "status": "verified",
      "sourceUrl": "https://main.qcloudimg.com/raw/document/product/pdf/1729_105924_cn.pdf",
      "sourceType": "official_pricing",
      "verifiedAt": "2026-12-17",
      "note": null
    },
    "startingPrice": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "API按token/张按量计费与月/年/买断周期枚举冲突，不冒充订阅起步价；单价见 pricingModel，且新购已迁移 TokenHub"
    },
    "commercialUse": {
      "value": null,
      "status": "pending",
      "sourceUrl": null,
      "sourceType": null,
      "verifiedAt": null,
      "note": "已读官方页仅生图「有权自主处理生成图像」，全模态（生文/视频/3D）商用授权未明示、服务条款全文未取得，不外推，开源权重协议不适用于 API 口径"
    },
    "chineseSupport": {
      "value": "官方定位中文理解与创作；生图中文语义理解，翻译模型支持中文/繁体/粤语",
      "status": "verified",
      "sourceUrl": "https://main.qcloudimg.com/raw/document/product/pdf/1729_97729_cn.pdf",
      "sourceType": "official_product",
      "verifiedAt": "2026-12-17",
      "note": null
    }
  }
]
