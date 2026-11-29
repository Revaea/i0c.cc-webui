# @nami/database-cosmos

共用的 Node.js Cosmos SDK 客户端、事务批次、有预算限制的查询和显式容器初始化。

遵循仓库根目录的 Apache-2.0 许可证，需要 Node.js 22 与根目录声明的 pnpm 版本。

在仓库根目录运行 `pnpm --filter @nami/database-cosmos check` 或 `pnpm --filter @nami/database-cosmos build` 进行类型检查；两者都不会修改云端资源。

使用前准备 Azure Cosmos DB for NoSQL 数据库，配置服务端密钥并显式初始化容器，详见[部署步骤](../../apps/docs/zh-CN/deployment/databases.md#使用-azure-cosmos-db-for-nosql)。SDK 不进入 Runtime。
