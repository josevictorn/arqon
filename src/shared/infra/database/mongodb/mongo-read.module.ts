import {
  type DynamicModule,
  Global,
  Inject,
  Injectable,
  Module,
} from "@nestjs/common";
import { MongoReadService } from "./mongo-read.service";
import type { ViewDefinition } from "./view-definition";
import { ViewIndexSynchronizer } from "./view-index-synchronizer";
import { ViewRegistry } from "./view-registry";

const FEATURE_VIEWS = Symbol("MONGO_FEATURE_VIEWS");

/** Registers the views of one `forFeature` call when it is instantiated. */
@Injectable()
class ViewFeatureRegistrar {
  constructor(
    @Inject(FEATURE_VIEWS) views: readonly ViewDefinition[],
    registry: ViewRegistry
  ) {
    registry.register(views);
  }
}

/**
 * Host of `forFeature`. A separate class on purpose: returning
 * `{ module: MongoReadModule }` would make Nest instantiate one more
 * `MongoReadService` (one more connection) per feature.
 */
@Module({})
class MongoViewsFeatureModule {}

/**
 * Read side MongoDB (T3.06): the connection (`MongoReadService`) and the boot
 * index sync of every view declared with `forFeature`.
 */
@Global()
@Module({
  exports: [MongoReadService, ViewRegistry],
  providers: [MongoReadService, ViewRegistry, ViewIndexSynchronizer],
})
export class MongoReadModule {
  /**
   * Declares a module's views. The views go in a `useValue` (part of the
   * dynamic module metadata), so distinct `forFeature` calls never collapse
   * into the same Nest module.
   */
  static forFeature(views: readonly ViewDefinition[]): DynamicModule {
    return {
      module: MongoViewsFeatureModule,
      providers: [
        { provide: FEATURE_VIEWS, useValue: views },
        ViewFeatureRegistrar,
      ],
    };
  }
}
