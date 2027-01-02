import { chat } from "../handler";
export const GET = (req, ctx) => chat(req, ctx, "feed");
export const POST = (req, ctx) => chat(req, ctx, "send");
