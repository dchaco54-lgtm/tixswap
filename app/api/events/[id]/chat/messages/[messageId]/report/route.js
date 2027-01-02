import { chat } from "../../../handler";
export const POST = (req, ctx) => chat(req, ctx, "report");
