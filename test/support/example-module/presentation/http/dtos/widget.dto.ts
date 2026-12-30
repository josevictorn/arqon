import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { idParamSchema } from "@/shared/infra/http/validation/uuid-v7.schema";

export class WidgetTitleDto extends createZodDto(
  z.object({ title: z.string().min(1).max(80) })
) {}

export class ExampleWidgetIdDto extends createZodDto(idParamSchema) {}
