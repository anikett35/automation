// The dealer conversation: everything missing is asked in one message; a single detail is asked alone,
// with options to tap (or reply with a number).
//
// The bot remembers what it asked (PendingCar.ask). The dealer's next message is first read as an
// answer to that question: a tapped option, its number ("2"), or a plain answer ("54000",
// "7.85 lakh", "black", a VIN, an RC number, "yes"). Anything that is not an answer (a long
// description, new photos, "key: value" lines) goes through the normal reading instead, so free
// messages keep working. Only what the dealer, the RC or the photos say is used: nothing is guessed.

import type { CarDetails, RequiredField } from './dealersip/parse';
import { fixTyping, parseIndianNumber } from './dealersip/parse';
import { closestWord } from './conflicts';
import { normalizeRc, plateInVin } from './dealersip/rc';
import type { TrimOption } from './dealersip/trims';
import { rupees } from './replies';

export type AskField = RequiredField | 'many' | 'confirm' | 'change' | 'client' | 'clientNumber' | 'whichCar';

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
  /** Dealer kept their own name for a model that is not in the Dealersip list. */
  ownName?: boolean;
  /** Dealer has no VIN: Facebook and Instagram only. */
  noVin?: boolean;
  /** Which of the cars found in one batch this is (its place in the list). */
  which?: number;
}

const NOT_AN_ANSWER: Answer = { consumed: false };

/** Order in which missing details are asked. */
export const ASK_ORDER: RequiredField[] = ['model', 'price', 'kilometers', 'year', 'exteriorColor', 'interiorColor', 'vin'];

/** The name and an example of each detail, for asking several in one message. */
export const DETAIL_NAMES: Record<RequiredField, [string, string]> = {
  model: ['Car model and variant', 'Alto 800 VXI'],
  price: ['Price', '4.4 lakh'],
  kilometers: ['Kilometres', '54000 km'],
  year: ['Year', '2018 model'],
  exteriorColor: ['Colour', 'white colour'],
  interiorColor: ['Interior colour', 'black interior'],
  vin: ['VIN (or write *no vin*)', 'no vin'],
};

/** Everything still missing, asked once: the dealer answers in one message, typed any way. */
export function manyQuestion(fields: RequiredField[]): Question {
  return {
    ask: { field: 'many', choices: [] },
    text: `*Send these in one message:*\n${fields.map((f) => `• ${DETAIL_NAMES[f][0]}`).join('\n')}\n\nExample: _${fields.map((f) => DETAIL_NAMES[f][1]).join(', ')}_`,
  };
}

// Words that show a short message is about something else than the colour or the model asked for.
const NOT_A_COLOUR = /\b(vin|rc|number|owner|petrol|diesel|cng|insurance|price|km|kms|yes|no|ok|okay|sir|wait|hi|hello)\b/i;
const NOT_A_MODEL = /\b(vin|owner|insurance|price|km|kms|colou?r|interior)\b/i;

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

const YES = /^(yes+|yse|y|ok|okay|post|post now|post it|list it|done|haan|ha|han|ho|hoy|confirm|go|go ahead|theek hai|thik hai|sahi hai)(\s+(sir|bhai|ji))?\s*[.!]*$/i;
const NO = /^(no|nahi|nako|cancel|stop|drop)\s*[.!]*$/i;
const CHANGE = /^(change|chnage|cahnge|chang|edit|correct|badlo|change something)\s*[.!]*$/i;

const AMOUNT = /^\s*(?:rs\.?|₹|inr)?\s*[\d][\d.,]*\s*(?:k|thousand|l|lac|lacs|lakh|lakhs|cr|crore|crores)?\s*(?:\/-|only)?\s*$/i;
const KM = /^\s*[\d][\d.,]*\s*(?:k|thousand)?\s*(?:km|kms|kilometers|kilometres)?\s*(?:run|running|driven)?\s*$/i;

/** Reads one message as an answer to the open question. */
export function interpretAnswer(ask: Ask | null | undefined, text: string): Answer {
  if (!ask || !text || !text.trim()) return NOT_AN_ANSWER;
  const raw = fixTyping(text.trim());
  // Client step: "Ramesh 9172003735" (name and number together, or only the number); "2" = no client.
  // Read before the "key: value" rule, so "Ramesh: 9172003735" and "mobile: 9172003735" work too.
  if (ask.field === 'clientNumber' && !tappedChoice(raw)) {
    if (/^(2|skip|skp|sikp|skipp)[.)]?$/i.test(raw)) return { consumed: true, client: 'skip' };
    const client = parseClient(raw);
    return client ? { consumed: true, client } : NOT_AN_ANSWER;
  }
  // "price: 450000" / "km: 54000" lines name their own field: the normal reading handles them, so
  // they are never taken as the answer to a different question.
  // The plate sent again at the VIN question ("rc: MH12AB1234") is an answer to it.
  if (/^\s*[a-z][a-z _]{0,20}\s*[:=]/i.test(raw) && !tappedChoice(raw) && !(ask.field === 'vin' && plateInVin(raw))) return NOT_AN_ANSWER;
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

  if (ask.field === 'whichCar') {
    if (choice?.id === 'car_cancel') return { consumed: true, action: 'cancel' };
    const cars = ask.choices.filter((c) => c.id.startsWith('car_which_'));
    if (choice) return { consumed: true, which: cars.indexOf(choice) };
    // "same car", "yes": the car the dealer wrote, which is the first one.
    if (YES.test(raw) || /^(it is |its )?(the )?same( car)?( only| hai| he)?\s*[.!]*$/i.test(raw)) return { consumed: true, which: 0 };
    // "venue": the name of one of them.
    const said = raw.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
    const words = cars.map((c) => (c.description ?? c.title).toLowerCase().split(/[^a-z0-9]+/));
    const named = raw.length <= 60 ? cars.filter((_, i) => said.some((w) => words[i].includes(w) && !words.some((other, j) => j !== i && other.includes(w)))) : [];
    return named.length === 1 ? { consumed: true, which: cars.indexOf(named[0]) } : NOT_AN_ANSWER;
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
      if (choice?.id === 'car_own') return { consumed: true, ownName: true };
      if (choice?.id.startsWith('car_trim_')) {
        const id = Number(choice.id.slice('car_trim_'.length));
        if (id > 0) return { consumed: true, trim: { id, name: choice.description ?? choice.title } };
      }
      // A short model name ("Fortuner 4x4") answers the question; a long message is read normally.
      // It must contain a real word ("Fortuner"), not just "54k" or "7.5 lakh".
      const words = raw.toLowerCase().match(/[a-z]{3,}/g) ?? [];
      const realWord = words.some((w) => !/^(km|kms|lakh|lakhs|lac|lacs|crore|thousand|only|rs|inr)$/.test(w));
      if (raw.length <= 60 && !/\n/.test(raw) && realWord && !normalizeRc(raw) && !NOT_A_MODEL.test(raw)) return { consumed: true, details: { model: raw } };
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
      // "blak", "wite", "gray" are the colours of the list, typed wrongly.
      const value = choice ? choice.title : /^[a-z][a-z ]{1,24}$/i.test(raw) && raw.split(/\s+/).length <= 3 && !NOT_A_COLOUR.test(raw)
        ? titleCase(closestWord(raw.toLowerCase(), COLORS.map((c) => c.toLowerCase())) ?? raw) : null;
      return value ? { consumed: true, details: { [ask.field]: value } as CarDetails } : NOT_AN_ANSWER;
    }
    case 'vin': {
      if (choice?.id === 'car_no_vin') return { consumed: true, noVin: true };
      // The dealer may use the number plate in place of the VIN: the website accepts it with "RC" in front.
      // Only the plate that was already looked up: a new one is looked up first, which can give the real VIN.
      const noted = ask.choices.find((c) => c.id.startsWith(PLATE_AS_VIN));
      const rc = choice && choice === noted ? noted.id.slice(PLATE_AS_VIN.length) : plateInVin(raw);
      if (rc) return { consumed: true, details: { registration: rc, ...(noted?.id === `${PLATE_AS_VIN}${rc}` ? { vin: `RC${rc}` } : {}) } };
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

const short = (text: string, max: number) => (text.length > max ? text.slice(0, max - 1) + '…' : text);

/** Two car names in one batch, often one car with a badly read photo: the dealer says which it is. */
export function whichCarQuestion(labels: string[]): Question {
  return {
    ask: { field: 'whichCar', choices: [
      ...labels.map((label, i) => ({ id: `car_which_${i}`, title: short(label, 20), description: label })),
      { id: 'car_cancel', title: 'Two different cars', description: 'Two different cars: drop these and send one car at a time' },
    ] },
    text: `*Which car is this?*\nI see two names: ${labels.join(' and ')}.\nYour photos and details are kept. No need to send them again.`,
  };
}

/** The single question for `field`. `modelOptions`: Dealersip trims to pick from. */
export function questionFor(field: RequiredField, opts: { modelOptions?: TrimOption[]; modelGiven?: string; ownName?: string; noChoices?: boolean; rc?: string } = {}): Question {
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
      // A WhatsApp list holds 10 rows: the dealer's own name, the models and "Other".
      const options = (opts.modelOptions ?? []).slice(0, opts.ownName ? 8 : 9);
      if (options.length === 0) {
        return plain(opts.modelGiven
          ? `*Which model is it?*\n"${opts.modelGiven}" is not in the Dealersip model list.\nType the exact model and variant, or add it in Dealersip first.`
          : `*Which car is it?*\nType the make, model and variant, example: Maruti Suzuki Baleno Delta${opts.rc ? '' : '\nOr send the RC number.'}`);
      }
      return {
        ask: { field, choices: withOther([
          ...(opts.ownName ? [{ id: 'car_own', title: short(`Keep ${opts.ownName}`, 24), description: `${short(opts.ownName, 40)} (Facebook + Instagram only)` }] : []),
          ...options.map((o) => ({ id: `car_trim_${o.id}`, title: short(o.name, 24), description: o.name })),
        ]) },
        text: opts.ownName
          ? `*"${opts.modelGiven}" is not in the Dealersip model list.*\nThe first choice keeps your name, without the website.\nFor the website too, pick the closest model. If yours is not here, choose *Other* and type it.`
          : opts.modelGiven
          ? `*"${opts.modelGiven}" is not in the Dealersip model list.*\nPick the right one. If yours is not here, choose *Other* and type it.`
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
      if (opts.rc) {
        return {
          ask: { field, choices: [{ id: `${PLATE_AS_VIN}${opts.rc}`, title: 'Use number plate', description: 'Website, Facebook and Instagram' }, { id: 'car_no_vin', title: 'No VIN now', description: 'No VIN: post on Facebook and Instagram only' }] },
          text: `*Send the VIN (chassis number)*\nRC ${opts.rc} is noted. That is the number plate. The website also needs the VIN: 17 letters and numbers, on the RC book and the insurance paper.\n\nNo VIN? Choose *Use number plate*, or type *no vin*.`,
        };
      }
      return plain('*Send the RC number or the VIN*\nexample: MH12AB1234\nWith the RC number, model, year and VIN are filled automatically.\n\nNo RC or VIN yet? Type *no number* and the car goes to Facebook and Instagram only (not on the website).');
  }
}

/** Id of the choice that posts the number plate as the VIN; the plate follows it. */
const PLATE_AS_VIN = 'car_plate_vin_';

/** Where to post. Website is always done (Dealersip). The caption is always made by the bot. */
export const CHANNEL_CHOICES: Record<string, Channels> = {
  car_web: { facebook: false, instagram: false },
  car_fb: { facebook: true, instagram: false },
  car_ig: { facebook: false, instagram: true },
  car_all: { facebook: true, instagram: true },
};

export function confirmQuestion(): Question {
  return {
    ask: { field: 'confirm', choices: [
      { id: 'car_web', title: 'Website only' },
      { id: 'car_all', title: 'Website + Facebook + Instagram' },
      { id: 'car_cancel', title: 'Cancel' },
    ] },
    text: '*Where do you want to post this car?*',
  };
}

/** A car without a VIN is posted as soon as the client step is answered: the dealer is told first. */
const POSTS_NEXT = '\n\nAfter this the car is posted on Facebook and Instagram. Type *cancel* to stop.';

/** Asked once per car, before the posting menu: add the client's number or skip. */
export function clientQuestion(postsNext = false): Question {
  return {
    ask: { field: 'client', choices: [
      { id: 'car_client_add', title: 'Add name and number' },
      { id: 'car_client_skip', title: 'Skip' },
    ] },
    text: `*Client details?*\nAdd the client name and number for your own record. It is not shown in any post.${postsNext ? POSTS_NEXT : ''}`,
  };
}

export function clientNumberQuestion(postsNext = false): Question {
  return {
    ask: { field: 'clientNumber', choices: [] },
    text: `*Type the client name and number*\nExample: Ramesh 98XXXXXXXX\n\nReply *2* to continue without a client.${postsNext ? POSTS_NEXT : ''}`,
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
