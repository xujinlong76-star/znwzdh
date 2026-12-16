# P0-15：生产数据库迁移台账只读盘点手册

> 本手册只读取 `_schema_migrations`，不修改任何数据库对象或数据。请在生产只读副本或具备 SELECT 权限的只读会话中执行。不要把连接串、密码、访问令牌或用户数据粘贴到工单或聊天中。

## 目标

为 P0-14 的 38 条内置迁移建立可审查的历史台账证据，确认每个已应用版本的 `version`、`checksum`，识别 16 位小写十六进制内容哈希，并与代码中的静态 checksum / 当前运行时精确重算值逐版本比对。

本流程不重置台账、不更新 checksum、不运行迁移、不调用 `force`。查询结果只作为离线核验输入。

## 执行前检查

1. 确认当前连接指向预期生产数据库和正确 schema。
2. 使用只读账号；若平台支持事务只读模式，开启后再执行查询。
3. 先执行表存在性检查。若表不存在，停止并记录，不要创建表。
4. 导出文件应保存在受控运维存储中，访问范围仅限迁移审计人员。无需导出业务表、用户表或站点数据。

## PostgreSQL

### 1. 只读确认表存在

```sql
SELECT to_regclass('public._schema_migrations') AS migration_ledger;
```

若结果为 `NULL`，停止后续查询并调查 schema / 数据库指向，不要创建或修复台账。

### 2. 导出逐版本台账

```sql
BEGIN READ ONLY;

SELECT
  version,
  name,
  applied_at,
  checksum,
  length(checksum) AS checksum_length,
  (checksum ~ '^[0-9a-f]{16}$') AS is_legacy_hex16
FROM public._schema_migrations
ORDER BY version;

COMMIT;
```

### 3. 汇总 checksum 形态

```sql
SELECT
  CASE
    WHEN checksum ~ '^[0-9a-f]{16}$' THEN 'hex16'
    WHEN checksum ~ '^[0-9a-f]{64}$' THEN 'hex64'
    ELSE 'other'
  END AS checksum_kind,
  count(*) AS row_count
FROM public._schema_migrations
GROUP BY 1
ORDER BY 1;
```

## SQLite

### 1. 只读确认表存在

```sql
SELECT name
FROM sqlite_master
WHERE type = 'table' AND name = '_schema_migrations';
```

若无结果，停止后续查询并记录，不要创建表。

### 2. 导出逐版本台账

```sql
PRAGMA query_only = ON;

SELECT
  version,
  name,
  applied_at,
  checksum,
  length(checksum) AS checksum_length,
  (
    length(checksum) = 16
    AND checksum NOT GLOB '*[^0-9a-f]*'
  ) AS is_legacy_hex16
FROM _schema_migrations
ORDER BY version;
```

### 3. 汇总 checksum 形态

```sql
SELECT
  CASE
    WHEN length(checksum) = 16 AND checksum NOT GLOB '*[^0-9a-f]*' THEN 'hex16'
    WHEN length(checksum) = 64 AND checksum NOT GLOB '*[^0-9a-f]*' THEN 'hex64'
    ELSE 'other'
  END AS checksum_kind,
  count(*) AS row_count
FROM _schema_migrations
GROUP BY checksum_kind
ORDER BY checksum_kind;
```

## 离线逐版本核验规则

将导出结果与当前待审查提交中的 `BUILTIN_MIGRATIONS` 对照：

1. **版本范围**：只对代码中 38 个内置迁移版本做自动匹配；未知版本单独列出，不自动删除或改写。
2. **静态值匹配**：`ledger.checksum === migration.checksum` 时记录为 `static_exact`。
3. **当前运行时历史值**：仅当 `ledger.checksum` 与该版本当前运行时的 `computeMigrationChecksum(name, up.toString())` 完全相等时，记录为 `runtime_exact_legacy`。
4. **跨运行时历史值**：其余 16 位 hex 全部标记为 `unverified_hex16`，不得因格式正确而豁免。必须结合部署时构建产物、运行时版本、历史发布 SHA 和该迁移源码闭包证据逐版本核验。
5. **精确白名单**：只有完成证据复核的版本，才允许将该版本的完整 checksum 字符串加入 `LEGACY_MIGRATION_CONTENT_CHECKSUMS[version]`；不得使用通配符、正则或格式匹配。
6. **异常值**：重复版本、空 checksum、非预期格式、版本不存在于当前清单等情况均需人工调查，不得静默修复。

## 审计交付物

建议保存以下最小证据包：

- 原始只读导出（CSV/JSON），记录数据库标识的非敏感别名、导出时间（UTC）、执行人和查询版本。
- 38 个内置版本逐项对照表：`version`、代码静态 checksum、台账 checksum、分类、证据来源、复核人。
- 未匹配 / 未知版本清单及处理结论。
- 第二人复核记录。只有在双人复核后，才可提出逐版本精确白名单变更 PR。

不要把原始生产数据库凭据、连接串或含业务数据的备份附入 PR。

## 安全边界

- 本手册中的 SQL 全部是 `SELECT` 或只读会话设置；没有 `INSERT`、`UPDATE`、`DELETE`、`ALTER`、`DROP`、`CREATE`。
- 不会更改 `_schema_migrations`，不会触发迁移执行。
- 本 PR 仅提供审计程序和 SQL 模板，不代表已经连接或读取生产数据库。
- 在拿到真实导出并逐版本复核前，P0-14 的跨运行时历史兼容仍属于待验证项。
