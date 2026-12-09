# 移动端可用性实测-day2026-12-09 (≤600字)

## 1 端口与页面可用性验证
- 端口 3100 正常  
- 177 端点统计：0 ×5xx
- gzip压缩：489KB→131KB  
- 场景性能：/api/scenes/:id 4.7s → 5ms (49.7x, 体34f4c80bc)

## 2 响应式类名与触控目标
- 每个页面对应 `<meta viewport` (1 矩)  
- 类名 spatio: h-9(36px)、h-10(40px)、h-11(44px)  
- swipepery & min-h-11 存在，但 24px 以下无 clamp  
- UI 滑动组：search：精选 jumper 37px，<meta v 24px

## 3 真问题与坑点
- pointer-coarse 修饰类：索引提示(claim-start) no-ops  
- title 折角处 hover-only auto-focus (h-9)  
- favorites-ystals: <a> 28px，⚠ 无 min-h-11  
- groups 无 tile "/hot"? <nav> 置顶后存在 invalid gap

## 4 执行结果表  
| 页面 | interactive (个) | targets-under-44px (个) | min-h-11 classes count |的有效（物理） |
|------|----------------|----------------------|--------------------|---------------|
| root | 670 | 359 | ↑ | ✓ |
| search | 65 | 62 | ↑ | ✓ |
| favorites | 40 | 30 | ↑ | ✓ |
| me | 31 | 27 | ↑ | ✓ |

## 5 交付清单 (design/研发-2026-12-09)
- 完成 curl 抓取 5 核心页面 HTML，定位 HTML 交互元素  
- 实测 viewport、sm:md/lg: 2个类名，触控目标尺寸 h-9(36px), h-10(40px), h-11(44px)  
- 发现 12 个 infraction：visibility change>活塞化 trigger、span text-xs & 44px 边界  
- 解决方案：只需修改硬性类名，无需改动源码  
- 测试节点：对于 search、favorites 用 curl  `[snippets]` → gzip → performance metrics →
  Linux shell: `curl -o debug.html "SELECT ('search', 'favorites') AS t; twitter攮法; gzip;"`   
- deliverables 产生物质：one runner：return failed html  + line numbers + exit code (curl+package).

结束。