export type Action = 'read' | 'edit' | 'delete';
export type Row = Record<string, any>;

/** The few read-only calls the engine makes, so it can be tested without an org. */
export type OrgClient = {
  query(soql: string): Promise<Row[]>;
  toolingQuery(soql: string): Promise<Row[]>;
  describeGlobal(): Promise<Array<{ name: string; keyPrefix?: string | null }>>;
  describe(object: string): Promise<{ name: string; label: string; fields: Row[] }>;
};

/** What a grant allows: 1 read, 2 read and edit, 3 read, edit and delete. */
export type Level = 0 | 1 | 2 | 3;

export type Reason = { source: string; level: Level };

export type LayerName = 'user' | 'object' | 'record' | 'field';

export type Layer = {
  name: LayerName;
  /** null when it could not be determined */
  ok: boolean | null;
  /** Everything found that gives enough access for the action */
  grantedBy: string[];
  /** Why it blocks, when ok is false */
  blocker?: string;
  suggestions: string[];
};

export type Report = {
  user: { id: string; name: string; username: string; profile: string | null; role: string | null };
  record: { id: string; object: string; name: string | null; owner: string | null };
  field: string | null;
  action: Action;
  /** null when Salesforce gave no verdict and nothing else blocks the user */
  allowed: boolean | null;
  /** Salesforce's own UserRecordAccess answer for this record */
  salesforceVerdict: { read: boolean; edit: boolean; delete: boolean } | null;
  layers: Layer[];
  notes: string[];
};

export type Comparison = {
  user: Report;
  comparedTo: Report;
  /** For each layer that stops the first user only: what gives it to the other one */
  differences: Array<{ layer: LayerName; grantedBy: string[] }>;
};
