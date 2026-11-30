import { both, type Condition, either, isOps, listed, spelled } from "./condition-words.ts";
import { mapping } from "./rule-words.ts";

const LOOKS_LIKE_WORDS: Readonly<Record<string, string>> = {
  password_reset: "a password reset",
  login_code: "a login code",
};

function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return [value];
}

/** A `from` condition as words after "from": an address, a domain, or the condition spelled out. */
function sender(condition: Condition): string {
  const plain = listed(condition, (a) => a);
  if (plain !== null) return plain;
  if (isOps(condition) && Array.isArray(condition["any_domain_in"])) {
    return `anyone at ${either(condition["any_domain_in"].map(String))}`;
  }
  return `a sender that ${spelled(condition)}`;
}

/** `except: [{ from: ... }]`: the senders an entry leaves out. */
function exceptWords(except: unknown): string {
  const senders = asList(except).map((item) => sender(mapping(item)["from"]));
  return `, except email from ${either(senders)}`;
}

/** Pure: one hide entry as a sentence. Hiding only ever takes email away from agents. */
export function hideInWords(entry: Record<string, unknown>): string {
  const email = mapping(entry["email"]);
  const parts = Object.entries(email)
    .filter(([key]) => key !== "except")
    .map(([key, condition]) => {
      switch (key) {
        case "from": {
          const plain = listed(condition, (a) => a);
          if (plain !== null) return `from ${plain}`;
          if (isOps(condition) && Array.isArray(condition["any_domain_in"])) {
            return `from anyone at ${either(condition["any_domain_in"].map(String))}`;
          }
          return `when the sender ${spelled(condition)}`;
        }
        case "to": {
          const plain = listed(condition, (a) => a);
          if (plain === null) return `when the recipients ${spelled(condition)}`;
          return `sent to ${plain}`;
        }
        case "subject":
          return `whose subject ${spelled(condition)}`;
        case "labels": {
          const plain = listed(condition, (l) => l);
          if (plain === null) return `when labels ${spelled(condition)}`;
          return `labelled ${plain}`;
        }
        case "looks_like": {
          const kinds = asList(condition).map((k) => LOOKS_LIKE_WORDS[String(k)] ?? String(k));
          return `that looks like ${either(kinds)}`;
        }
        default:
          return `when ${key} ${spelled(condition)}`;
      }
    });
  let except = "";
  if (email["except"] !== undefined) except = exceptWords(email["except"]);
  return `Hide email ${both(parts)} from every agent${except}.`;
}
