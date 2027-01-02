import { chat } from "./handler";
export const GET = (req, ctx) => chat(req, ctx, "room");
export const PATCH = (req, ctx) => chat(req, ctx, "lock");
