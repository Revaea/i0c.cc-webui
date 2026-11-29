---
title: 初始化或更新数据库
description: 第一次部署时创建表；版本升级需要新表或字段时，再更新已有数据库。
---

# 初始化或更新数据库

数据库命令的名字很容易混在一起。第一次部署空数据库时运行 `pnpm database:init`；已有实例升级到需要新表或字段的版本时，才运行对应的 `pnpm database:update`。

这两类命令都不会把 PostgreSQL 数据搬到 D1，也不会反向搬运。如果只是想确认连接是否正常，打开插件状态页即可，不要用写入命令试连接。

这些命令不会跟随构建或应用启动自动执行。这样做是为了避免一次普通部署在你没有确认数据库目标时改动数据。

## 第一次部署

先按照[准备数据库](/zh-CN/deployment/databases)创建 PostgreSQL，或为 D1 分别创建规则数据库和统计数据库。让当前终端能够读取相应凭据后，在仓库根目录运行：

```sh
pnpm database:init
```

命令会读取仓库当前选择的数据库类型，先准备规则和设置需要的表，再准备统计表。若选择 GitHub 保存规则，该部分没有数据库表，会自动跳过。

表已经是最新版本时可以再次运行。它不会创建云数据库、部署应用，也不会替你在不同数据库之间复制记录。

完成后打开 WebUI。空数据库会进入“初始化此部署”页面；在那里才会创建第一份实例设置和空规则集。

## 更新已有数据库

只有当前版本确实带来了新的数据库结构时，才需要更新。建议按下面的顺序处理：

1. 确认命令将连接到哪一个数据库；
2. 备份数据，或确认它只是可丢弃的测试库；
3. 确认新旧应用版本如何兼容这次结构变化；
4. 运行下表中准确对应的命令；
5. 查看插件健康状态，再验证 WebUI 和统计查询；
6. 验证完成前保留旧部署和回滚办法。

| 数据库 | 保存的内容 | 命令 |
| --- | --- | --- |
| PostgreSQL | 规则、设置与修订 | `pnpm database:update postgres repository` |
| PostgreSQL | 统计事件与聚合 | `pnpm database:update postgres analytics` |
| D1 | 规则、设置与修订 | `pnpm database:update d1 repository` |
| D1 | 统计事件与聚合 | `pnpm database:update d1 analytics` |

PostgreSQL 默认从 `DATABASE_URL` 读取连接地址。D1 则读取启动配置中的 Account ID、Database ID，以及 `CLOUDFLARE_D1_API_TOKEN`。

## D1 为什么有两条命令

D1 使用两个独立数据库：一个保存规则和设置，一个保存统计。它们各有自己的表和版本记录，所以不要把两个 Database ID 填反，也不要以为更新其中一个会顺带更新另一个。

## “Schema migration” 指什么

源码和数据库工具仍会把新增表、字段、索引或约束称为 **Schema migration**。在这份文档里称为“数据库更新”，是为了和 PostgreSQL、D1 之间搬运业务数据区分开。

真正更换数据库时，初始化和更新命令只负责准备目标结构。已有规则、修订和统计还需要单独导出、转换、导入、核对，并为失败准备回滚方案。

## Cosmos DB 容器

先按[准备数据库](/zh-CN/deployment/databases#使用-azure-cosmos-db-for-nosql)创建 Cosmos DB for NoSQL 账户与数据库，再由 `pnpm database:init` 初始化选中的容器。命令使用 `webui.cosmos` 和 `AZURE_COSMOS_KEY`，不会创建账户、数据库或调整吞吐量。

| 数据库 | 保存的内容 | 命令 |
| --- | --- | --- |
| Cosmos DB | 规则、设置与修订 | `pnpm database:update cosmos repository` |
| Cosmos DB | 统计事件、归因与元数据 | `pnpm database:update cosmos analytics` |

容器使用 `/pk` 分区键；统计容器要求 `defaultTtl: -1`，配置容器关闭 TTL。工具只初始化并检查版本与容器用途，不会自动替换不兼容的容器，也不会迁移其他数据库的数据。
