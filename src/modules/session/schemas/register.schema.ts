import { z } from "zod";

import { errorResponseSchema } from "@/lib/http/responses";
import { emailSchema, nameSchema, passwordSchema } from "@/lib/validation/schemas";
import { sessionClientHeadersSchema, sessionTokenSchema } from "@/modules/session/schemas/session.schemas";
import { userSummarySchema } from "@/modules/users/schemas/user.schemas";

export const registerBodySchema = z.object({
  name: nameSchema.describe("Nome do usuário."),
  email: emailSchema.describe("E-mail de acesso (único)."),
  password: passwordSchema.describe("Senha."),
});

export type RegisterBody = z.infer<typeof registerBodySchema>;

export const registerResponseSchema = z.object({
  success: z.literal(true),
  user: userSummarySchema,
  token: sessionTokenSchema,
});

export const registerRouteSchema = {
  tags: ["Session"],
  summary: "Cria uma conta e inicia a sessão",
  description:
    "Cria o usuário e abre a sessão como o login: cookie na web, token no corpo (sem cookie) com `X-Client-Type: mobile`. Com `SINGLE_TENANT` ligada (padrão), o usuário entra na Empresa Padrão, criada pela migration `add_default_company`: se ela não tem administrador ativo, vira o `Administrador` dela (catálogo inteiro de permissões; o cargo é criado se faltar); senão, entra sem cargo (`permissions: []`; o administrador concede o acesso). A falta dela (migrations não aplicadas, ou empresa excluída) responde 503 sem criar nada. Com `SINGLE_TENANT=false`, cria a empresa, o cargo `Administrador` dela (catálogo inteiro de permissões) e o usuário vinculado a esse cargo.",
  headers: sessionClientHeadersSchema,
  body: registerBodySchema,
  response: {
    201: registerResponseSchema,
    400: errorResponseSchema,
    409: errorResponseSchema,
    429: errorResponseSchema,
    503: errorResponseSchema,
  },
};
