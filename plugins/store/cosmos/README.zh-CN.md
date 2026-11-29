# @nami/plugin-analytics-store-cosmos

使用 Cosmos DB for NoSQL 保存统计，支持事务去重、入口归因、TTL 和有预算限制的按需报表。

遵循仓库根目录的 Apache-2.0 许可证，需要 Node.js 22 与根目录声明的 pnpm 版本。

在仓库根目录运行 `pnpm --filter @nami/plugin-analytics-store-cosmos check` 或 `pnpm --filter @nami/plugin-analytics-store-cosmos build` 进行类型检查；两者都不会修改云端资源。

使用前准备 Azure Cosmos DB for NoSQL 数据库，配置服务端密钥并显式初始化容器，详见[部署步骤](../../../apps/docs/zh-CN/deployment/databases.md#使用-azure-cosmos-db-for-nosql)。SDK 不进入 Runtime。
