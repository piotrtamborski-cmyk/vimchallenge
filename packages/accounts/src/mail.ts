/** Sending the sign-in links: through Resend in production, to the log in development. */

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export type Mailer = (mail: Mail) => Promise<void>;

export class MailError extends Error {}

/** Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
export function resendMailer(apiKey: string, from: string, f: typeof fetch = fetch): Mailer {
  return async (mail) => {
    let res: Response;
    try {
      res = await f('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new MailError(`Resend could not be reached: ${(err as Error).message}`);
    }
    if (!res.ok) throw new MailError(`Resend refused the message: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  };
}

/** Prints the message instead of sending it; for development only. */
export function logMailer(log: (line: string) => void = console.log): Mailer {
  return async (mail) => log(`[mail] to ${mail.to}: ${mail.subject}\n${mail.text}`);
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The words of the sign-in message, in the reader's language (the site passes them). */
export interface MailWords {
  signIn: { subject: string; intro: string; button: string };
  add: { subject: string; intro: string; button: string };
  /** Under the link: how long it works, and what to do if it was not asked for. */
  note: string;
}

export const ENGLISH_MAIL: MailWords = {
  signIn: { subject: 'Sign in to vimchallenge', intro: 'Open this link to sign in to vimchallenge:', button: 'Sign in' },
  add: {
    subject: 'Add your email address to vimchallenge',
    intro: 'Open this link to add this address to your vimchallenge account:',
    button: 'Add address',
  },
  note: 'The link works once and expires in 15 minutes. If you didn’t ask for it, ignore this message: nothing happens unless the link is opened.',
};

/** The message with a sign-in link, or with a link that adds the address to an account. */
export function signInMail(to: string, url: string, adding: boolean, words: MailWords = ENGLISH_MAIL): Mail {
  const w = adding ? words.add : words.signIn;
  const text = [w.intro, '', url, '', words.note].join('\n');
  const html = [`<p>${escape(w.intro)}</p>`, `<p><a href="${escape(url)}">${escape(w.button)}</a></p>`, `<p>${escape(words.note)}</p>`].join('\n');
  return { to, subject: w.subject, text, html };
}
