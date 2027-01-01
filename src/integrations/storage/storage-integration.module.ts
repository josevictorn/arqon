import { Module } from "@nestjs/common";
import { StorageGateway } from "./contracts/storage.gateway";
import { S3StorageAdapter } from "./providers/s3/s3-storage.adapter";

/**
 * Object storage (T5.02). Not global: the module that needs the gateway
 * imports it. Needs `EnvModule` and `ResilienceModule`.
 */
@Module({
  exports: [StorageGateway],
  providers: [{ provide: StorageGateway, useClass: S3StorageAdapter }],
})
export class StorageIntegrationModule {}
