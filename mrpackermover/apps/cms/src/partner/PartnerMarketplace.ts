import type { GlobalConfig } from 'payload';
import { isRole } from '../access/index.js';
import { LEAD_SOURCES } from '../components/dashboard/lead-status.js';
import {
  FEEDBACK_QUESTION_TYPES,
  FEEDBACK_QUESTIONS_DEFAULT,
  REFERRAL_MESSAGE_DEFAULT,
  REFERRAL_TERMS_DEFAULT,
  MAX_PARTNERS_PER_LEAD,
  MOVE_KINDS,
  options,
} from './constants.js';
import { clearSettingsCache } from './settings.js';

/**
 * Partner marketplace settings: the master switch, which leads we keep for our own team
 * (everything else also goes to partners), payment details shown when a partner buys,
 * support contacts, Refer a friend and the app feedback questions.
 *
 * OFF until switched on. With it off nothing goes to partners by itself (staff can still
 * give a lead by hand from "Leads given to partners").
 */
export const PartnerMarketplace: GlobalConfig = {
  slug: 'partner-marketplace',
  label: 'Partner marketplace',
  admin: {
    group: 'Partners',
    description:
      'Which leads we keep and which go to partners, payment details, support, referrals and app feedback.',
    hidden: ({ user }) => !['admin', 'handler'].includes(String((user as { role?: string })?.role)),
  },
  access: {
    read: ({ req }) => isRole(req, 'admin', 'handler'),
    update: ({ req }) => isRole(req, 'admin'),
  },
  hooks: { afterChange: [() => clearSettingsCache()] },
  fields: [
    {
      type: 'tabs',
      tabs: [
        {
          label: 'Selling',
          description:
            'How it works: every lead comes to our team as usual. Leads that match a row in "Leads we keep" stay with us (up to the number a day you set); everything else is also given to up to 2 partners who bought a package for that city and kind of move. See the result on the Partner desk.',
          fields: [
            {
              name: 'enabled',
              type: 'checkbox',
              defaultValue: false,
              label: 'Give leads to partners automatically',
              admin: {
                description:
                  'Master switch. Off = no lead goes to partners by itself (you can still give one by hand).',
              },
            },
            {
              name: 'keepRules',
              type: 'array',
              label: 'Leads we keep',
              labels: { singular: 'Keep rule', plural: 'Keep rules' },
              admin: {
                initCollapsed: false,
                description:
                  'Each row: which leads stay with our team. Leave a box empty for "any". Example: City = Noida, How many a day = 20 → the first 20 Noida leads each day are ours, the 21st onwards go to partners. Or Connection = IVR with no number → every IVR lead is ours.',
              },
              fields: [
                {
                  type: 'row',
                  fields: [
                    {
                      name: 'cities',
                      type: 'relationship',
                      relationTo: 'locations',
                      hasMany: true,
                      label: 'City (pickup)',
                      filterOptions: { type: { equals: 'city' } },
                      admin: { width: '50%', description: 'Empty = any city.', allowCreate: false },
                    },
                    {
                      name: 'dailyLimit',
                      type: 'number',
                      min: 1,
                      label: 'How many a day we keep',
                      admin: {
                        width: '50%',
                        description: 'Empty = keep all of them. Counts reset at midnight.',
                      },
                    },
                  ],
                },
                {
                  type: 'row',
                  fields: [
                    {
                      name: 'sources',
                      type: 'select',
                      hasMany: true,
                      label: 'Came from',
                      options: options(LEAD_SOURCES),
                      admin: { width: '33%', description: 'Empty = any.' },
                    },
                    {
                      name: 'connection',
                      type: 'text',
                      label: 'Or from this connection',
                      admin: {
                        width: '33%',
                        placeholder: 'e.g. IVR',
                        description:
                          'Part of a connection name in Settings → Integrations (IVR, a Facebook form…).',
                      },
                    },
                    {
                      name: 'moveKinds',
                      type: 'select',
                      hasMany: true,
                      label: 'Kind of move',
                      options: options(MOVE_KINDS.filter((k) => k.value !== 'other')),
                      admin: { width: '33%', description: 'Empty = any.' },
                    },
                  ],
                },
                {
                  type: 'row',
                  fields: [
                    {
                      name: 'name',
                      type: 'text',
                      label: 'Name (optional)',
                      admin: { width: '60%', placeholder: 'e.g. Noida first 20' },
                    },
                    {
                      name: 'enabled',
                      type: 'checkbox',
                      defaultValue: true,
                      label: 'On',
                      admin: { width: '40%' },
                    },
                  ],
                },
              ],
            },
            {
              name: 'otherLeads',
              type: 'radio',
              label: 'All other leads',
              defaultValue: 'partners',
              options: [
                { label: 'Give to partners (also stay with our team)', value: 'partners' },
                { label: 'Keep for our team only', value: 'keep' },
              ],
              admin: { layout: 'vertical' },
            },
            {
              name: 'sellLostKept',
              type: 'checkbox',
              defaultValue: true,
              label: 'When our team marks a kept lead Lost, give it to partners',
            },
            {
              name: 'fillDailyMinimums',
              type: 'checkbox',
              defaultValue: false,
              label:
                'If a partner is below their package’s daily minimum, give them leads we would keep',
              admin: {
                description:
                  'Off: partners below their minimum only get first pick of the leads that go to partners. On: a new lead we would keep goes to them instead, until they reach today’s minimum.',
              },
            },
            {
              type: 'collapsible',
              label: 'More settings',
              admin: { initCollapsed: true },
              fields: [
                {
                  type: 'row',
                  fields: [
                    {
                      name: 'maxPartnersPerLead',
                      type: 'number',
                      defaultValue: MAX_PARTNERS_PER_LEAD,
                      min: 1,
                      max: MAX_PARTNERS_PER_LEAD,
                      admin: { width: '33%', description: 'Partners per lead (1 or 2).' },
                    },
                    {
                      name: 'staleAfterHours',
                      type: 'number',
                      defaultValue: 48,
                      min: 1,
                      admin: {
                        width: '33%',
                        description: 'Never give a lead older than this (hours).',
                      },
                    },
                    {
                      name: 'badLeadReportHours',
                      type: 'number',
                      defaultValue: 48,
                      min: 1,
                      admin: {
                        width: '33%',
                        description: 'Hours a partner has to report a bad lead.',
                      },
                    },
                  ],
                },
                {
                  name: 'neverSellAccountCustomers',
                  type: 'checkbox',
                  defaultValue: true,
                  label:
                    'Never give leads from customers signed in to their account on our website',
                },
              ],
            },
          ],
        },
        {
          label: 'Payment details',
          fields: [
            {
              name: 'payeeName',
              type: 'text',
              admin: { description: 'Name the partner sees on the UPI app.' },
            },
            { name: 'upiId', type: 'text', label: 'UPI ID' },
            { name: 'qrImage', type: 'upload', relationTo: 'media', label: 'UPI QR code' },
            {
              name: 'bankDetails',
              type: 'textarea',
              admin: { description: 'Account name, number, IFSC, bank (for bank transfer).' },
            },
            {
              name: 'instructions',
              type: 'textarea',
              defaultValue:
                'Pay the exact amount, then send the UTR / reference number and a screenshot. Your package starts as soon as we confirm the payment, usually within a few hours.',
            },
            {
              name: 'unpaidOrderDays',
              type: 'number',
              defaultValue: 3,
              min: 1,
              admin: { description: 'Unpaid orders are cancelled after this many days.' },
            },
          ],
        },
        {
          label: 'Support',
          fields: [
            { name: 'supportPhone', type: 'text' },
            { name: 'supportWhatsapp', type: 'text' },
            { name: 'supportEmail', type: 'email' },
            { name: 'supportHours', type: 'text', defaultValue: 'Mon–Sat, 9 AM – 8 PM' },
            {
              name: 'minAppVersion',
              type: 'text',
              admin: {
                description: 'Oldest app version allowed (the app asks older ones to update).',
              },
            },
            {
              name: 'agreementText',
              type: 'textarea',
              label: 'Partner agreement',
              admin: {
                rows: 12,
                description:
                  'The agreement partners accept when they sign up. The app shows this text when they tap "partner agreement". Plain text; a blank line starts a new paragraph.',
              },
            },
            {
              name: 'agreementUrl',
              type: 'text',
              admin: {
                description:
                  'Optional: a web page with the same agreement. Leave empty until that page exists.',
              },
            },
          ],
        },
        {
          label: 'Refer a friend',
          description:
            'A partner shares their code; a mover who signs up with it and buys their first package earns the partner free leads, added to their current package (or their next one).',
          fields: [
            {
              name: 'referralsEnabled',
              type: 'checkbox',
              defaultValue: false,
              label: 'Show "Refer a friend" in the app and give rewards',
            },
            {
              type: 'row',
              fields: [
                {
                  name: 'referralRewardLeads',
                  type: 'number',
                  defaultValue: 5,
                  min: 0,
                  max: 100,
                  admin: {
                    width: '50%',
                    description:
                      'Free leads the partner who referred gets, per mover who joins and buys.',
                  },
                },
                {
                  name: 'referralWelcomeLeads',
                  type: 'number',
                  defaultValue: 0,
                  min: 0,
                  max: 100,
                  admin: {
                    width: '50%',
                    description: 'Free leads added to the new mover’s first package (0 = none).',
                  },
                },
              ],
            },
            {
              name: 'appLink',
              type: 'text',
              admin: {
                description:
                  'Where the shared message sends people: the Play Store / App Store link. Needed before switching referrals on.',
              },
            },
            {
              name: 'referralMessage',
              type: 'textarea',
              defaultValue: REFERRAL_MESSAGE_DEFAULT,
              admin: {
                description:
                  'The text partners share. {code} and {link} are filled in automatically.',
              },
            },
            {
              name: 'referralTerms',
              type: 'textarea',
              defaultValue: REFERRAL_TERMS_DEFAULT,
              admin: { description: 'Shown in the app under "Terms".' },
            },
          ],
        },
        {
          label: 'App feedback',
          description:
            'The questions partners answer in the app under "App feedback", next to a 1 to 5 star rating and a comment box. Answers are in Partners → App feedback.',
          fields: [
            {
              name: 'feedbackQuestions',
              type: 'array',
              labels: { singular: 'Question', plural: 'Questions' },
              admin: {
                description:
                  'Shown in this order. Questions that mention leads, customers or quotes are asked only after the partner’s first lead. Changing a question does not change answers already sent.',
              },
              defaultValue: FEEDBACK_QUESTIONS_DEFAULT.map(({ question, type, required }) => ({
                question,
                type,
                required,
              })),
              fields: [
                { name: 'question', type: 'text', required: true, maxLength: 200 },
                {
                  type: 'row',
                  fields: [
                    {
                      name: 'type',
                      type: 'select',
                      required: true,
                      defaultValue: 'yes-no',
                      options: options(FEEDBACK_QUESTION_TYPES),
                      admin: { width: '50%' },
                    },
                    {
                      name: 'required',
                      type: 'checkbox',
                      defaultValue: true,
                      label: 'Must be answered',
                      admin: { width: '50%' },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};
