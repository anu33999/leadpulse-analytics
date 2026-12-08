'use strict';

// Dimension catalogues used by the dummy-data generator and by the dashboard
// (funnel stage names, feature names, etc). Weights are relative.

// quality: lead-score bias; invalid: share of junk numbers; cpl: cost per lead (INR)
const SOURCES = [
  { name: '99acres', w: 22, quality: 0.15, invalid: 0.05, cpl: 310 },
  { name: 'MagicBricks', w: 16, quality: 0.1, invalid: 0.06, cpl: 290 },
  { name: 'Housing.com', w: 12, quality: 0.08, invalid: 0.06, cpl: 270 },
  { name: 'Google Ads', w: 11, quality: 0.2, invalid: 0.04, cpl: 420 },
  { name: 'Facebook Ads', w: 9, quality: -0.1, invalid: 0.09, cpl: 180 },
  { name: 'NoBroker', w: 7, quality: 0.05, invalid: 0.05, cpl: 240 },
  { name: 'Website form', w: 7, quality: 0.3, invalid: 0.03, cpl: 90 },
  { name: 'Instagram', w: 6, quality: -0.15, invalid: 0.08, cpl: 160 },
  { name: 'Google Maps', w: 4, quality: 0.1, invalid: 0.04, cpl: 60 },
  { name: 'JustDial', w: 3, quality: -0.25, invalid: 0.14, cpl: 150 },
  { name: 'Square Yards', w: 2, quality: 0.05, invalid: 0.06, cpl: 260 },
  { name: 'Referral', w: 1.5, quality: 0.55, invalid: 0.01, cpl: 0 },
];

const CAMPAIGNS = {
  'Google Ads': ['Search – 2BHK Pune', 'Search – Luxury Mumbai', 'PMax – Bengaluru Launch', 'Brand – Generic'],
  'Facebook Ads': ['Lead Form – Diwali Offer', 'Lead Form – Ready to Move', 'Retargeting – Site Visitors'],
  Instagram: ['Reels – Sample Flat Tour', 'Story – Weekend Site Visit'],
  '99acres': ['Featured listing', 'Standard listing'],
  MagicBricks: ['Featured listing', 'Standard listing'],
  'Housing.com': ['Featured listing', 'Standard listing'],
  'Square Yards': ['Standard listing'],
  NoBroker: ['Owner plan'],
};

const CHANNELS = [
  ['WhatsApp', 58],
  ['Web chat', 14],
  ['Instagram DM', 8],
  ['Messenger', 7],
  ['Email', 8],
  ['SMS', 5],
];

const CITIES = [
  { name: 'Mumbai', w: 24, premium: 1.6, langs: [['English', 40], ['Hinglish', 35], ['Hindi', 12], ['Marathi', 13]], localities: ['Andheri West', 'Powai', 'Thane West', 'Bandra West', 'Malad', 'Navi Mumbai'] },
  { name: 'Pune', w: 20, premium: 1.0, langs: [['English', 42], ['Hinglish', 25], ['Marathi', 23], ['Hindi', 10]], localities: ['Hinjewadi', 'Baner', 'Wakad', 'Kharadi', 'Hadapsar', 'Wagholi'] },
  { name: 'Bengaluru', w: 22, premium: 1.15, langs: [['English', 62], ['Hinglish', 14], ['Kannada', 14], ['Hindi', 10]], localities: ['Whitefield', 'Sarjapur Road', 'HSR Layout', 'Electronic City', 'Hebbal'] },
  { name: 'Hyderabad', w: 13, premium: 0.95, langs: [['English', 50], ['Telugu', 25], ['Hinglish', 15], ['Hindi', 10]], localities: ['Gachibowli', 'Kondapur', 'Kokapet', 'Kompally'] },
  { name: 'Delhi NCR', w: 15, premium: 1.25, langs: [['Hinglish', 45], ['Hindi', 30], ['English', 25]], localities: ['Gurugram Sec 65', 'Noida Extension', 'Dwarka Expressway', 'Greater Noida West'] },
  { name: 'Chennai', w: 6, premium: 0.9, langs: [['English', 55], ['Tamil', 35], ['Hinglish', 10]], localities: ['OMR', 'Velachery', 'Porur'] },
];

// budgets: buy bands, weighted per property type
const PROPERTY_TYPES = [
  { name: '1 BHK', w: 18, budgets: [['< ₹50L', 55], ['₹50L – 1Cr', 40], ['₹1 – 2Cr', 5]] },
  { name: '2 BHK', w: 34, budgets: [['< ₹50L', 15], ['₹50L – 1Cr', 55], ['₹1 – 2Cr', 27], ['₹2 – 5Cr', 3]] },
  { name: '3 BHK', w: 24, budgets: [['₹50L – 1Cr', 20], ['₹1 – 2Cr', 55], ['₹2 – 5Cr', 22], ['₹5Cr +', 3]] },
  { name: '4+ BHK', w: 6, budgets: [['₹1 – 2Cr', 20], ['₹2 – 5Cr', 55], ['₹5Cr +', 25]] },
  { name: 'Villa', w: 5, budgets: [['₹1 – 2Cr', 25], ['₹2 – 5Cr', 50], ['₹5Cr +', 25]] },
  { name: 'Plot', w: 7, budgets: [['< ₹50L', 40], ['₹50L – 1Cr', 40], ['₹1 – 2Cr', 20]] },
  { name: 'Commercial', w: 6, budgets: [['₹50L – 1Cr', 30], ['₹1 – 2Cr', 40], ['₹2 – 5Cr', 30]] },
];

// Midpoint in INR used for deal value
const BUDGET_VALUE = {
  '< ₹50L': 38e5, '₹50L – 1Cr': 75e5, '₹1 – 2Cr': 145e5, '₹2 – 5Cr': 320e5, '₹5Cr +': 720e5,
  '< ₹25K/mo': 18e3, '₹25 – 50K/mo': 36e3, '₹50K – 1L/mo': 72e3, '₹1L+/mo': 150e3,
};
const RENT_BUDGETS = [['< ₹25K/mo', 38], ['₹25 – 50K/mo', 38], ['₹50K – 1L/mo', 18], ['₹1L+/mo', 6]];

const BUDGET_ORDER = ['< ₹50L', '₹50L – 1Cr', '₹1 – 2Cr', '₹2 – 5Cr', '₹5Cr +', '< ₹25K/mo', '₹25 – 50K/mo', '₹50K – 1L/mo', '₹1L+/mo'];

const TOPICS = {
  Buy: [['Price & payment plan', 26], ['Site visit booking', 18], ['Possession date', 12], ['Home loan / EMI', 12], ['Floor plan & carpet area', 9], ['Amenities', 7], ['RERA & legal docs', 6], ['Location & connectivity', 6], ['Negotiation / offers', 4]],
  Rent: [['Rental availability', 34], ['Site visit booking', 22], ['Deposit & brokerage', 18], ['Pet / bachelor policy', 10], ['Location & connectivity', 10], ['Amenities', 6]],
  Investment: [['Rental yield / ROI', 30], ['Price & payment plan', 22], ['RERA & legal docs', 16], ['Appreciation outlook', 16], ['Site visit booking', 10], ['Negotiation / offers', 6]],
};

const DROP_REASONS = [
  ['No reply after first message', 34],
  ['Budget mismatch', 18],
  ['Location mismatch', 13],
  ['Just browsing', 14],
  ['Bought / rented elsewhere', 9],
  ['Duplicate lead', 7],
  ['Timeline > 6 months', 5],
];

// speed: multiplier on pickup time (lower is faster); skill: close-rate bias
const AGENTS = [
  { name: 'Priya Sharma', w: 22, speed: 0.7, skill: 0.08, csat: 0.2 },
  { name: 'Rahul Verma', w: 19, speed: 1.0, skill: 0.03, csat: 0.0 },
  { name: 'Ananya Iyer', w: 17, speed: 0.85, skill: 0.06, csat: 0.15 },
  { name: 'Vikram Singh', w: 16, speed: 1.4, skill: 0.0, csat: -0.15 },
  { name: 'Sneha Patil', w: 14, speed: 0.9, skill: 0.05, csat: 0.1 },
  { name: 'Arjun Mehta', w: 12, speed: 1.2, skill: -0.02, csat: -0.05 },
];

const FUNNEL = [
  'Lead captured',
  'AI replied',
  'Lead engaged',
  'Qualified',
  'Site visit booked',
  'Site visit done',
  'Negotiation',
  'Deal closed',
];

const FEATURES = [
  'Reply generation',
  'Lead extraction (scraper)',
  'Intent classification',
  'Lead scoring',
  'Handoff summary',
  'RAG embeddings',
];
const F = { REPLY: 0, EXTRACT: 1, INTENT: 2, SCORE: 3, SUMMARY: 4, RAG: 5 };

const MODELS = ['gemini-2.5-flash', 'gemini-2.5-pro', 'text-embedding-004'];

const HANDLERS = { ai: 'AI only', hybrid: 'AI → Human', human: 'Human only' };

// Relative lead arrival weight per IST hour (0..23)
const HOUR_WEIGHTS = [1, 0.6, 0.35, 0.25, 0.25, 0.4, 0.9, 1.8, 3, 4.2, 5.2, 5.6, 5.6, 5.2, 4.6, 4.4, 4.5, 4.8, 5.3, 6, 6.6, 6.2, 4.6, 2.4];


// Real-estate projects (Plausible "sites" → consolidated view = all projects)
const PROJECTS = [
  { name: 'Skyline Residences', city: 'Mumbai' },
  { name: 'Green Valley Villas', city: 'Pune' },
  { name: 'Tech Park Homes', city: 'Bengaluru' },
  { name: 'Lakeview Towers', city: 'Hyderabad' },
  { name: 'Metro Heights', city: 'Delhi NCR' },
  { name: 'Coastal Greens', city: 'Chennai' },
  { name: 'Resale & Rentals', city: null },
];

// Goals = conversion events a lead can trigger (stored as a bitmask on the lead)
const GOALS = [
  'Brochure downloaded',
  'Price list requested',
  'Call requested',
  'Home loan enquiry',
  'Site visit booked',
  'Booking amount paid',
];

// Funnels: ordered steps; each step is a predicate on a lead.
const hasGoal = (i) => (l) => (l.goals & (1 << i)) !== 0;
const atStage = (i) => (l) => l.stage >= i;
const FUNNELS = [
  { id: 'sales', name: 'Full sales funnel', type: 'sequential', steps: FUNNEL.map((n, i) => ({ name: n, test: atStage(i) })) },
  { id: 'ai', name: 'AI qualification', type: 'sequential', steps: [0, 1, 2, 3].map((i) => ({ name: FUNNEL[i], test: atStage(i) })) },
  { id: 'visit', name: 'Site visit → deal', type: 'sequential', steps: [3, 4, 5, 6, 7].map((i) => ({ name: FUNNEL[i], test: atStage(i) })) },
  { id: 'brochure', name: 'Brochure → booking', type: 'flexible', steps: [0, 2, 4, 5].map((i) => ({ name: GOALS[i], test: hasGoal(i) })) },
];

// Plain-language definitions shown on hover (Plausible "metrics definitions")
const METRIC_DEFS = {
  leads: 'Every enquiry captured from portals, ads, forms and chat in this period.',
  qualified: 'Leads the AI marked as qualified: budget, location and timeline confirmed.',
  visits: 'Leads that booked a site visit (AI or agent).',
  closed: 'Leads that paid a booking amount. Recent leads may still convert later.',
  aiFrt: 'Median time from the lead’s first message to the AI’s first reply.',
  handoffRate: 'Share of contacted leads the AI handed over to a human agent.',
  tokens: 'Gemini input + output tokens across all AI features.',
  cost: 'Gemini spend in USD at list prices from src/config.js.',
};

const FIRST_NAMES = ['Aarav', 'Vivaan', 'Aditya', 'Rohan', 'Kabir', 'Ishaan', 'Arnav', 'Siddharth', 'Karan', 'Nikhil', 'Amit', 'Rajesh', 'Suresh', 'Manish', 'Deepak', 'Ananya', 'Diya', 'Saanvi', 'Aditi', 'Kavya', 'Meera', 'Pooja', 'Neha', 'Shreya', 'Riya', 'Sunita', 'Lakshmi', 'Farhan', 'Imran', 'Zoya', 'Harpreet', 'Gurpreet', 'Venkat', 'Karthik', 'Divya'];
const LAST_NAMES = ['Sharma', 'Patel', 'Reddy', 'Nair', 'Iyer', 'Kulkarni', 'Deshpande', 'Gupta', 'Singh', 'Khan', 'Joshi', 'Rao', 'Menon', 'Agarwal', 'Chopra', 'Bose', 'Das', 'Pillai', 'Shetty', 'Jain'];

module.exports = {
  SOURCES, CAMPAIGNS, CHANNELS, CITIES, PROPERTY_TYPES, BUDGET_VALUE, RENT_BUDGETS, BUDGET_ORDER,
  TOPICS, DROP_REASONS, AGENTS, FUNNEL, PROJECTS, GOALS, FUNNELS, METRIC_DEFS, FEATURES, F, MODELS, HANDLERS, HOUR_WEIGHTS, FIRST_NAMES, LAST_NAMES,
};
