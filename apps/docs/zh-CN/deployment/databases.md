---
title: 准备数据库
description: 创建 PostgreSQL、D1 或 Cosmos DB 存储，并在第一次部署前初始化 Nami 需要的表。
---

# 准备数据库

数据库只由 WebUI 使用。它保存实例设置、重定向规则、修订历史和可选统计；Runtime 不连接数据库。

如果你还没有明确选择，先用 PostgreSQL。仓库默认配置已经选择它，而且一个数据库就够用。

## 使用 PostgreSQL

先在 Neon 或其他 PostgreSQL 服务中创建一个空数据库，取得连接地址。它通常类似：

```dotenv
DATABASE_URL="postgresql://user:password@host/database?sslmode=require"
```

把这个值放到 WebUI 的部署环境中。运行初始化命令的本地 Shell 也需要临时读取同一个值。

在仓库根目录安装依赖后执行：

```sh
pnpm database:init
```

这条命令会依次准备规则与设置需要的表，再准备统计表。它只处理仓库启动配置中当前选中的数据库插件；表已经是最新版本时可以安全重复执行。

完成后，你会得到一个结构已经准备好、但还没有实例文档的数据库。第一次打开 WebUI 时，初始化页面会创建首份设置和空规则集。

## 使用 Cloudflare D1

D1 需要两个空数据库：

- 规则数据库，保存设置、规则和修订；
- Analytics 数据库，保存事件和聚合统计。

在 Cloudflare Dashboard 中创建它们，然后记下 Account ID 和两个 Database ID。接着修改 `packages/config/src/defaults.ts`：

1. 把 `data.repository.provider` 改为 `"d1"`；
2. 把 `webui.analyticsStore.provider` 改为 `"d1"`；
3. 填写 `webui.d1.accountId` 与两个 `databaseIds`。

为 WebUI 和本地初始化命令提供一个具有这两个 D1 数据库读写权限的 Token：

```dotenv
CLOUDFLARE_D1_API_TOKEN="your-d1-read-write-api-token"
```

然后仍然从仓库根目录运行：

```sh
pnpm database:init
```

内置 WebUI 默认通过 Cloudflare 的服务端 API 访问 D1。以后如果把 WebUI 放到能注入原生 D1 Binding 的 Host，也可以让自定义适配器使用同一套数据库契约。

## 使用 Azure Cosmos DB for NoSQL

使用**单写入区域**和 **Session 一致性**。先在 Azure 创建账户和名为 `nami` 的数据库。若使用免费层，创建账户时启用免费层，再为数据库配置 **1000 RU/s 的手动共享吞吐量**。下面的两个容器共用该额度，不要分别给容器配置独立吞吐量。WebUI 尽量部署在数据库附近的区域。详见 [Azure 免费层要求](https://learn.microsoft.com/en-us/azure/cosmos-db/free-tier)。

在 `packages/config/src/defaults.ts` 中，将 `data.repository` 和 `webui.analyticsStore` 的 `provider` 设为 `"cosmos"`，填写已有的 `webui.cosmos`：

```ts
cosmos: {
  endpoint: "https://your-account.documents.azure.com:443/",
  keyBinding: "AZURE_COSMOS_KEY",
  databaseId: "nami",
  containerIds: { analytics: "analytics", dataRepository: "repository" },
  requestTimeoutMs: 10_000,
},
```

在 WebUI 环境及运行 `pnpm database:init` 的终端中设置 `AZURE_COSMOS_KEY`，不要把密钥写入启动配置或交给 Runtime。初始化要求数据库已有共享吞吐量，并在**已有数据库**中创建两个容器，使用 `/pk` 分区键、指定索引和版本标记。此初始化工具不支持 Serverless 或未配置共享吞吐量的数据库。统计容器启用逐项 TTL（`defaultTtl: -1`），配置容器关闭 TTL。已有容器结构不兼容时会报错。构建和普通请求不会创建容器，也不会分配吞吐量。

配置仓库支持两份文档的原子快照、乐观保存、不可变版本、导入和恢复。一次保存事务连同历史记录须在应用的 1.8 MB 限制内，较大的规则集可以继续使用 PostgreSQL。每个逻辑分区还须满足 [Cosmos DB 服务限制](https://learn.microsoft.com/en-us/azure/cosmos-db/concepts-limits)。

统计按 Source 分区保存事件和上游声明，181 天后自动过期。报表复用 D1 的计算逻辑，包含入口归因与时区边界。查询按需读取保留的事件，不保存永久的小时或天级聚合。重建操作只检查保留的事件，返回 `rebuilt: false`；保留操作的删除计数为零，实际删除由 Cosmos 后台执行。

`@nami/analytics-store-cosmos` 支持 `maxQueryEvents`（默认最多读取 50000 条记录，含元数据）和 `maxQueryRU`（默认每份报表的查询页合计 5000 RU），查询期限为 25 秒。它们是每次报表的保护上限，**不是预配的 RU/s**；单页查询完成后才能检查实际 RU，因此可能超过剩余额度。超过预算会报错，不返回部分统计。数据量大时可缩短日期范围或调整预算。索引、读取、写入均消耗 RU，429 重试也会增加延迟。本适配器适合统计量较小的实例，不适合无限制扫描历史事件。

已有实例应在切换前导出设置与规则，重新构建 WebUI、初始化目标存储后再导入。在导入的设置中关闭旧 Repository/Store 声明，启用 `@nami/data-repository-cosmos` 和 `@nami/analytics-store-cosmos`，保留 `@nami/http-snapshot-source`；必要时先修改备份中的声明再导入。导入文件会保留原有插件选择。标准备份只含当前设置与规则，不含旧版本历史或统计事件，后两者需要单独迁移。只改启动配置不会复制数据或改写导入文件中的插件选择。


## 初始化不会自动发生

`pnpm build`、应用启动和普通健康检查都不会创建或更新表。第一次部署要先运行 `pnpm database:init`；已有实例在新版本增加 Schema 时，才使用[数据库更新](/zh-CN/operations/database)中的 `pnpm database:update` 命令。

切换 PostgreSQL、D1 与 Cosmos DB 也不会复制旧数据。更换数据库类型只会改变后续读写的位置；跨数据库搬迁需要单独导出、转换、导入和核对。

数据库准备好后，继续[部署 WebUI](/zh-CN/deployment/webui)。
