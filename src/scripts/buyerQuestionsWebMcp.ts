// WebMCP tool for Dolphin's own answers to plain buyer questions (the seven buyer-question pages).
// get_buyer_question_answer is read-only and registered sitewide through registerDolphinWebMcpTools
// (dolphinWebMcp.ts). The answers come from src/data/buyerQuestions.mjs through the same-origin record
// /technical-data/buyer-questions.v1.json and src/lib/buyerQuestions.mjs, the module the /mcp Worker
// uses too, so a page and an agent are handed the same words.
import {
  BUYER_ANSWER_DESCRIPTION,
  BUYER_ANSWER_TOOL,
  BUYER_QUESTIONS_PATH,
  getBuyerAnswers,
  isBuyerQuestionsRecord,
} from '../lib/buyerQuestions.mjs';

type JsonObject = Record<string, any>;
type Context = { signal?: AbortSignal };
type Deps = { fetchJson: (url: string, signal?: AbortSignal) => Promise<JsonObject> };

let dataCache: JsonObject | undefined;

async function getData(deps: Deps, signal?: AbortSignal): Promise<JsonObject> {
  if (dataCache) return dataCache;
  const data = await deps.fetchJson(BUYER_QUESTIONS_PATH, signal);
  if (!isBuyerQuestionsRecord(data)) throw new Error('DOLPHIN_BUYER_QUESTIONS_INVALID');
  dataCache = data;
  return data;
}

export function buyerQuestionsWebMcpTools(deps: Deps) {
  return [{
    name: BUYER_ANSWER_TOOL,
    title: 'Get Dolphin\'s answer to a buyer question',
    description: BUYER_ANSWER_DESCRIPTION,
    inputSchema: {
      type: 'object', additionalProperties: false, properties: {
        question: { type: 'string', maxLength: 200, description: 'The buyer\'s question or a topic, such as "how much does an industrial centrifuge cost", "warranty", "230 volts" or "how loud".' },
        page: { type: 'string', maxLength: 200, description: 'Optional page address or part of it, such as "/industrial-centrifuge-power-and-voltage/". Alone, it lists that page\'s questions.' },
      },
    },
    annotations: { readOnlyHint: true, untrustedContentHint: false, consequentialHint: false },
    execute: async (input: JsonObject, context?: Context): Promise<JsonObject> => {
      const signal = context?.signal;
      signal?.throwIfAborted();
      let data: JsonObject;
      try {
        data = await getData(deps, signal);
      } catch (error) {
        if (signal?.aborted) throw error;
        return {
          schemaVersion: 'dolphin-buyer-questions-v1', status: 'unavailable', data: null,
          answerability: { canStateAsFact: false, qualificationRequired: true, missingInputs: [] },
          warnings: ['The same-origin buyer-question answers are temporarily unavailable. Call (248) 522-2573.'], sources: [],
        };
      }
      return getBuyerAnswers(data, { question: input.question, page: input.page });
    },
  }];
}
