/**
 * 公开导航页写操作 REST 响应契约（Wave 2 P1-4）。
 */
import { z } from "zod";

export const PublicPageViewSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  folderId: z.string().nullable(),
  status: z.enum(["published", "unpublished"]),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const PublicPageCreateResponse = z.object({
  page: PublicPageViewSchema,
  url: z.string(),
});

export const PublicPageUpdateResponse = z.object({
  page: PublicPageViewSchema,
});
