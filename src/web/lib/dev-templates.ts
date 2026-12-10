// Security: no template asks for a password; a hosted form must never collect one.

export interface DevFormTemplate {
  id: string;
  label: string;
  prompt: string;
}

export const DEV_FORM_TEMPLATES: DevFormTemplate[] = [
  {
    id: 'waitlist',
    label: 'Waitlist',
    prompt: 'a waitlist form: their name, their email address, and what they hope to use it for',
  },
  {
    id: 'feedback',
    label: 'Feedback',
    prompt: 'a feedback form: what worked, what did not, and one thing they would change',
  },
  {
    id: 'contact',
    label: 'Contact',
    prompt: 'a contact form: their name, their email address, and a message',
  },
  {
    id: 'sign-in',
    label: 'Sign-in',
    prompt: 'a sign-in form that asks for an email address and a one-time code',
  },
  {
    id: 'newsletter',
    label: 'Newsletter',
    prompt: 'a newsletter sign-up: their email address, and how often they want to hear from us',
  },
  {
    id: 'beta',
    label: 'Beta application',
    prompt: 'an application for our beta: their name, email address, what they are building and what they want from it',
  },
  {
    id: 'support',
    label: 'Support request',
    prompt: 'a support request: their email address, what broke, what they expected to happen and what they have already tried',
  },
  {
    id: 'booking',
    label: 'Booking',
    prompt: 'a booking form: their name, email address, which day they want and anything we should know first',
  },
  {
    id: 'rsvp',
    label: 'Event RSVP',
    prompt: 'an RSVP for our event: their name, email address, whether they can come, and how many people they are bringing',
  },
  {
    id: 'one-question',
    label: 'One question',
    prompt: 'a single question form with one long answer box',
  },
];
