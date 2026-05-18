import { Mastra } from "@mastra/core/mastra";
import { PinoLogger } from "@mastra/loggers";
import { bassCoach } from "./agents/bass-coach";

export const mastra = new Mastra({
  agents: { bassCoach },
  logger: new PinoLogger({ name: "mastra-ai-musician", level: "info" }),
});
