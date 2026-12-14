/** What the Query page opens with. It has to run as it is, which a test checks. */
export const FIRST_QUERY = 'SELECT name, type, run_status\nFROM processors_info\nORDER BY name\nLIMIT 50;';
