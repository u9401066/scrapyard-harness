// SPDX-License-Identifier: Apache-2.0
// Recognize a textual call at the message boundary. Do not parse parameters
// from markup, or mistake a mention in ordinary prose for a call.
export function beginsWithToolMarkup(text: string) {
  return /^\s*(?:```(?:xml|html)?\s*)?<(?:\|?tool[_-]?calls?\|?(?=[\s>])|function(?:[_-]call)?(?=[=\s>]))/iu.test(
    text,
  );
}
