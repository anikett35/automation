// The dealer conversation: one question at a time, with options to tap (or reply with a number).
//
// The bot remembers what it asked (PendingCar.ask). The dealer's next message is first read as an
// answer to that question: a tapped option, its number ("2"), or a plain answer ("54000",
// "7.85 lakh", "black", a VIN, an RC number, "yes"). Anything that is not an answer (a long
// description, new photos, "key: value" lines) goes through the normal reading instead, so free
// messages keep working. Only what the dealer, the RC or the photos say is used: nothing is guessed.

import type { CarDetails, RequiredField } from './dealersip/parse';
import { parseIndianNumber } from './dealersip/parse';
import { normalizeRc } from './dealersip/rc';
import type { TrimOption } from './dealersip/trims';
import { rupees } from './replies';

export type AskField = RequiredField | 'confirm' | 'change' | 'client' | 'clientNumber';

export interface Choice {
  id: string;           // "car_..." so Wapkit's own flows never match it
  title: string;        // what the dealer sees / taps
  description?: string; // second line in a list
}

/** The open question, kept with the held car. */
export interface Ask {
  field: AskField;
  choices: Choice[];
}

export interface Channels { facebook: boolean; instagram: boolean }

export interface Answer {
  /** The message was an answer to the open question (it needs no AI reading). */
  consumed: boolean;
  /** Where to post (website is always done by Dealersip). Undefined = all. */
  channels?: Channels;
  details?: CarDetails;
  action?: 'post' | 'change' | 'cancel';
  /** Dealer picked a field to change (from the "Change" list). */
  changeField?: RequiredField;
  /** Dealer picked a Dealersip model from the list. */
  trim?: TrimOption;
  /** Dealer chose "Other": ask the same question again without options. */
  other?: boolean;
  /** Client typed for the car ("Ramesh 9172003735"), or "skip". Stored on the car, never posted. */
  client?: string | 'skip';
  /** Dealer chose "Add client number": the next message is the number. */
  clientTyping?: boolean;
}

const NOT_AN_ANSWER: Answer = { consumed: false };

/** Order in which missing details are asked. */
export const ASK_ORDER: RequiredField[] = ['model', 'price', 'kilometers', 'year', 'exteriorColor', 'interiorColor', 'vin'];

const COLORS = ['White', 'Black', 'Silver', 'Grey', 'Red', 'Blue', 'Brown', 'Beige'];
const INTERIOR = ['Black', 'Beige', 'Grey'];

const CHANGE_FIELDS: Array<{ field: RequiredField; title: string }> = [
  { field: 'price', title: 'Price' },
  { field: 'kilometers', title: 'Kilometres' },
  { field: 'exteriorColor', title: 'Colour' },
  { field: 'interiorColor', title: 'Interior colour' },
  { field: 'model', title: 'Model / variant' },
  { field: 'year', title: 'Year' },
  { field: 'vin', title: 'VIN or RC number' },
];

/** "[Button Clicked: car_post | Post now]" (Wapkit's text for a tapped button or list row). */
export function tappedChoice(text: string): string | null {
  const m = String(text ?? '').match(/^\s*\[Button Clicked:\s*([^|\]]+?)\s*(?:\|[^\]]*)?\]\s*$/i);
  return m ? m[1].trim() : null;
}

function choiceFor(ask: Ask, text: string): Choice | null {
  const id = tappedChoice(text);
  if (id) return ask.choices.find((c) => c.id === id) ?? null;
  const n = String(text).trim().match(/^(\d{1,2})[.)]?$/);
  if (n && ask.choices.length > 0) return ask.choices[Number(n[1]) - 1] ?? null;
  // Typing the option's own words ("post now", "beige") counts as choosing it.
  const t = String(text).trim().toLowerCase();
  return ask.choices.find((c) => c.title.toLowerCase() === t) ?? null;
}

const YES = /^(yes|y|ok|okay|post|post now|post it|list it|done|haan|ha|han|ho|hoy|confirm|go|go ahead|theek hai|thik hai|sahi hai)\s*[.!]*$/i;
const NO = /^(no|nahi|nako|cancel|stop|drop)\s*[.!]*$/i;
const CHANGE = /^(change|edit|correct|badlo|change something)\s*[.!]*$/i;

const AMOUNT = /^\s*(?:rs\.?|₹|inr)?\s*[\d][\d.,]*\s*(?:k|thousand|l|lac|lacs|lakh|lakhs|cr|crore|crores)?\s*(?:\/-|only)?\s*$/i;
const KM = /^\s*[\d][\d.,]*\s*(?:k|thousand)?\s*(?:km|kms|kilometers|kilometres)?\s*(?:run|running|driven)?\s*$/i;

/** Reads one message as an answer to the open question. */
export function interpretAnswer(ask: Ask | null | undefined, text: string): Answer {
  if (!ask || !text || !text.trim()) return NOT_AN_ANSWER;
  const raw = text.trim();
  // Client step: "Ramesh 9172003735" (name and number together, or only the number); "2" = no client.
  // Read before the "key: value" rule, so "Ramesh: 9172003735" and "mobile: 9172003735" work too.
  if (ask.field === 'clientNumber' && !tappedChoice(raw)) {
    if (/^(2|skip)[.)]?$/i.test(raw)) return { consumed: true, client: 'skip' };
    const client = parseClient(raw);
    return client ? { consumed: true, client } : NOT_AN_ANSWER;
  }
  // "price: 450000" / "km: 54000" lines name their own field: the normal reading handles them, so
  // they are never taken as the answer to a different question.
  if (/^\s*[a-z][a-z _]{0,20}\s*[:=]/i.test(raw) && !tappedChoice(raw)) return NOT_AN_ANSWER;
  const choice = choiceFor(ask, raw);
  // A tap from an earlier message: Cancel always works; any other old tap is used up without
  // meaning anything (never read as a model name or a colour), and the open question is asked again.
  const tapped = tappedChoice(raw);
  if (tapped && !choice) return tapped === 'car_cancel' ? { consumed: true, action: 'cancel' } : { consumed: true };

  if (ask.field === 'client') {
    if (choice?.id === 'car_client_add') return { consumed: true, clientTyping: true };
    if (choice?.id === 'car_client_skip') return { consumed: true, client: 'skip' };
    return NOT_AN_ANSWER;
  }

  if (ask.field === 'confirm') {
    const channels = CHANNEL_CHOICES[choice?.id ?? ''];
    if (channels) return { consumed: true, action: 'post', channels };
    if (choice?.id === 'car_cancel' || NO.test(raw)) return { consumed: true, action: 'cancel' };
    if (YES.test(raw)) return { consumed: true, action: 'post' };
    if (CHANGE.test(raw)) return { consumed: true, action: 'change' };
    return NOT_AN_ANSWER;
  }
  if (ask.field === 'change') {
    if (choice) {
      const f = CHANGE_FIELDS.find((c) => `car_change_${c.field}` === choice.id);
      if (f) return { consumed: true, changeField: f.field };
    }
    return NOT_AN_ANSWER;
  }
  if (choice?.id === 'car_other') return { consumed: true, other: true };

  switch (ask.field) {
    case 'model': {
      if (choice?.id.startsWith('car_trim_')) {
        const id = Number(choice.id.slice('car_trim_'.length));
        if (id > 0) return { consumed: true, trim: { id, name: choice.description ?? choice.title } };
      }
      // A short model name ("Fortuner 4x4") answers the question; a long message is read normally.
      // It must contain a real word ("Fortuner"), not just "54k" or "7.5 lakh".
      const words = raw.toLowerCase().match(/[a-z]{3,}/g) ?? [];
      const realWord = words.some((w) => !/^(km|kms|lakh|lakhs|lac|lacs|crore|thousand|only|rs|inr)$/.test(w));
      if (raw.length <= 60 && !/\n/.test(raw) && realWord && !normalizeRc(raw)) return { consumed: true, details: { model: raw } };
      return NOT_AN_ANSWER;
    }
    case 'price':
      if (AMOUNT.test(raw)) { const v = parseIndianNumber(raw); if (v) return { consumed: true, details: { price: v } }; }
      return NOT_AN_ANSWER;
    case 'kilometers':
      if (KM.test(raw)) { const v = parseIndianNumber(raw.replace(/\s*(km|kms|kilometers|kilometres|run|running|driven)\b/gi, '')); if (v) return { consumed: true, details: { kilometers: v } }; }
      return NOT_AN_ANSWER;
    case 'year': {
      const y = raw.match(/^\s*((?:19|20)\d{2})\s*(?:model)?\s*$/i);
      return y ? { consumed: true, details: { year: Number(y[1]) } } : NOT_AN_ANSWER;
    }
    case 'exteriorColor':
    case 'interiorColor': {
      const value = choice ? choice.title : /^[a-z][a-z ]{1,24}$/i.test(raw) && raw.split(/\s+/).length <= 3 ? titleCase(raw) : null;
      return value ? { consumed: true, details: { [ask.field]: value } as CarDetails } : NOT_AN_ANSWER;
    }
    case 'vin': {
      const rc = normalizeRc(raw);
      if (rc && raw.replace(/[\s-]/g, '').length <= 11) return { consumed: true, details: { registration: rc } };
      const vin = raw.toUpperCase().replace(/[\s-]/g, '');
      return /^[A-Z0-9]{11,20}$/.test(vin) && /\d/.test(vin) ? { consumed: true, details: { vin } } : NOT_AN_ANSWER;
    }
  }
  return NOT_AN_ANSWER;
}

/**
 * A client as typed: "Ramesh Patil +91 91720 03735", "9172003735 Ramesh" or only the number.
 * Returns "name number" (or the number). Null without a 10 to 13 digit phone number, and for long
 * messages (a car's details with a phone number in them are not a client).
 */
export function parseClient(text: string): string | null {
  const line = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (line.length > 60) return null;
  const match = line.match(/\+?\(?\d[\d ()-]{8,}\d/);
  if (!match) return null;
  const digits = match[0].replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 13) return null;
  const rest = line.replace(match[0], ' ').trim();
  // Another field ("price: ..."), not a client.
  const label = rest.match(/^([a-z][a-z _]{0,20}?)\s*[:=]/i)?.[1]?.toLowerCase();
  if (label && /^(price|km|kms|year|vin|rc|model|colou?r|interior|fuel|stock)/.test(label)) return null;
  const name = rest
    .replace(/\b(client|name|mobile|phone|number|contact|no)\b\s*[:=.-]?/gi, ' ')
    .replace(/[:=,;|/()+.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return name ? `${name} ${digits}` : digits;
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** One-line summary of what the bot has so far. */
export function summaryLine(d: CarDetails, trimName: string | null, photos: number): string {
  return [
    d.price ? rupees(d.price) : null,
    d.kilometers ? `${d.kilometers.toLocaleString('en-IN')} km` : null,
    d.exteriorColor ?? null,
    d.registration ? `RC ${d.registration}` : null,
    `${photos} photo${photos === 1 ? '' : 's'}`,
  ].filter(Boolean).join(' | ') + (trimName ? '' : '');
}

export interface Question {
  ask: Ask;
  text: string;
}

/** The single question for `field`. `modelOptions`: Dealersip trims to pick from. */
export function questionFor(field: RequiredField, opts: { modelOptions?: TrimOption[]; modelGiven?: string; noChoices?: boolean; rc?: string } = {}): Question {
  const plain = (text: string): Question => ({ ask: { field, choices: [] }, text });
  const withOther = (choices: Choice[]) => [...choices, { id: 'car_other', title: 'Other' }];
  if (opts.noChoices) {
    const hint: Record<RequiredField, string> = {
      model: '*Type the make, model and variant*\nexample: Maruti Suzuki Baleno Delta',
      price: '*Type the price*\nexample: 7.85 lakh',
      kilometers: '*Type the kilometres*\nexample: 54000',
      year: '*Type the year*\nexample: 2019',
      exteriorColor: '*Type the colour*',
      interiorColor: '*Type the interior colour*',
      vin: '*Type the VIN (chassis number) or the RC number*',
    };
    return plain(hint[field]);
  }
  switch (field) {
    case 'model': {
      const options = (opts.modelOptions ?? []).slice(0, 9);
      if (options.length === 0) {
        return plain(opts.modelGiven
          ? `*Which model is it?*\n"${opts.modelGiven}" is not in the Dealersip model list.\nType the exact model and variant, or add it in Dealersip first.`
          : '*Which car is it?*\nType the make, model and variant, example: Maruti Suzuki Baleno Delta\nOr send the RC number.');
      }
      return {
        ask: { field, choices: withOther(options.map((o) => ({ id: `car_trim_${o.id}`, title: o.name.length > 24 ? o.name.slice(0, 23) + '…' : o.name, description: o.name }))) },
        text: opts.modelGiven
          ? `*"${opts.modelGiven}" is not in the Dealersip model list.*\nPick the closest model:`
          : '*Which exact model is it?*',
      };
    }
    case 'price':
      return plain('*What is the price?*\nJust type it, example: 7.85 lakh or 785000');
    case 'kilometers':
      return plain('*How many kilometres has it run?*\nJust type the number, example: 54000');
    case 'year':
      return plain('*Which year is the car?*\nexample: 2019');
    case 'exteriorColor':
      return { ask: { field, choices: withOther(COLORS.map((c) => ({ id: `car_color_${c.toLowerCase()}`, title: c }))) }, text: '*What colour is the car?*' };
    case 'interiorColor':
      return { ask: { field, choices: withOther(INTERIOR.map((c) => ({ id: `car_interior_${c.toLowerCase()}`, title: c }))) }, text: '*Interior colour?*' };
    case 'vin':
      if (opts.rc) return plain(`*Send the VIN (chassis number)*\nRC ${opts.rc} is noted, but the website also needs the VIN. It is on the RC book and the insurance paper.\n\nNo VIN now? Type *no vin* and the car goes to Facebook and Instagram only (not on the website).`);
      return plain('*Send the RC number or the VIN*\nexample: MH12AB1234\nWith the RC number, model, year and VIN are filled automatically.\n\nNo RC or VIN yet? Type *no number* and the car goes to Facebook and Instagram only (not on the website).');
  }
}

/** Where to post. Website is always done (Dealersip). The caption is always made by the bot. */
export const CHANNEL_CHOICES: Record<string, Channels> = {
  car_web: { facebook: false, instagram: false },
  car_fb: { facebook: true, instagram: false },
  car_ig: { facebook: false, instagram: true },
  car_all: { facebook: true, instagram: true },
};

/** `socialOnly`: a car without RC or VIN cannot go on the website, so the website is not offered. */
export function confirmQuestion(socialOnly = false, hasRc = false): Question {
  if (socialOnly) {
    return {
      // "2" posts everywhere and "3" cancels, the same as in the question with the website.
      ask: { field: 'confirm', choices: [
        { id: 'car_fb', title: 'Facebook only' },
        { id: 'car_all', title: 'Facebook + Instagram' },
        { id: 'car_cancel', title: 'Cancel' },
      ] },
      text: `*Where do you want to post this car?*\nNo ${hasRc ? 'VIN' : 'RC or VIN'}, so it does not go on the website.`,
    };
  }
  return {
    ask: { field: 'confirm', choices: [
      { id: 'car_web', title: 'Website only' },
      { id: 'car_all', title: 'Website + Facebook + Instagram' },
      { id: 'car_cancel', title: 'Cancel' },
    ] },
    text: '*Where do you want to post this car?*',
  };
}

/** Asked once per car, before the posting menu: add the client's number or skip. */
export function clientQuestion(): Question {
  return {
    ask: { field: 'client', choices: [
      { id: 'car_client_add', title: 'Add name and number' },
      { id: 'car_client_skip', title: 'Skip' },
    ] },
    text: '*Client details?*\nAdd the client name and number for your own record. It is not shown in any post.',
  };
}

export function clientNumberQuestion(): Question {
  return {
    ask: { field: 'clientNumber', choices: [] },
    text: '*Type the client name and number*\nExample: Ramesh 98XXXXXXXX\n\nReply *2* to cancel (car continues without a client).',
  };
}

export function changeQuestion(): Question {
  return {
    ask: { field: 'change', choices: CHANGE_FIELDS.map((c) => ({ id: `car_change_${c.field}`, title: c.title })) },
    text: '*What do you want to change?*',
  };
}

/** Options as text, for when buttons are not available: "Reply with a number". */
export function numberedOptions(choices: Choice[]): string {
  if (choices.length === 0) return '';
  return 'Reply with a number:\n' + choices.map((c, i) => `*${i + 1}* ${c.description ?? c.title}`).join('\n');
}
