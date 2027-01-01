/** What `GET /board` answers, as far as the board reads it. */
import type { VisitClientExtras } from '@shared/client-types';
import type { Clash, LineStatus, VisitStage, VisitStatus } from '@shared/scheduling-types';

export interface BoardLine {
  id: string;
  service_id: string;
  name: string;
  staff_id: string | null;
  staff_name: string | null;
  resource_name: string | null;
  status: LineStatus;
  started_at: string | null;
  duration: number;
  processing: number;
  finishing: number;
}

export interface BoardVisit extends VisitClientExtras {
  id: string;
  customer_id: string | null;
  version: number;
  customer_name: string;
  customer_notes: string | null;
  notes: string | null;
  token: number | null;
  business_date: string;
  starts_at: string;
  arrived_at: string | null;
  visit_status: VisitStatus;
  stage: VisitStage;
  one_ticket: boolean;
  order_ids: number[];
  lines: BoardLine[];
  late: boolean;
  wait_minutes: number | null;
  amount: number;
  pay_order_id: number | null;
}

export interface FreePerson {
  id: string;
  name: string;
  until: string | null;
  next_client: string | null;
}

export interface Room {
  id: string;
  name: string;
  group_name: string;
}

export interface Board {
  today: string;
  now: string;
  slip_on_start: boolean;
  waiting: BoardVisit[];
  in_service: BoardVisit[];
  ready: BoardVisit[];
  paid_count: number;
  free: FreePerson[];
  resources: Room[];
}

/** A change the board asks for. A refusal that can be answered is kept and sent again with the answer. */
export interface Request {
  method: 'post' | 'put' | 'patch';
  url: string;
  body: Record<string, unknown>;
  done?: (data: { appointment: { id: string; version: number }; order: { id: number } }) => void;
  /** Set when starting a service, which can be answered with another person or room. */
  start?: { line: BoardLine };
}

export type Problem = Request & (
  | { code: 'needs_person'; free_people: { id: string; name: string }[] }
  | { code: 'clash'; clashes: Clash[] }
);

/** Present when somebody else changed the appointment first. */
export type Result = { version?: number };
export type Act = (request: Request) => Promise<Result>;
