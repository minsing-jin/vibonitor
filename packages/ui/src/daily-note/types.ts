export interface DailyNoteKanbanMove {
  issueId: string;
  title: string;
  fromStatus: string;
  toStatus: string;
  at: string;
}

export interface DailyNoteTerminalActivity {
  sessionId: string;
  title: string;
  cwd: string;
  lastActiveAt: string;
  recentCommands: string[];
}

export interface DailyNoteGithubActivity {
  repoFullName: string;
  commits: Array<{ sha: string; message: string; author: string; at: string; url: string }>;
  mergedPullRequests: Array<{ number: number; title: string; mergedAt: string; url: string; authorLogin: string }>;
}

export interface DailyNoteSections {
  date: string;
  kanbanMoves: DailyNoteKanbanMove[];
  terminalActivity: DailyNoteTerminalActivity[];
  githubActivity: DailyNoteGithubActivity | null;
}
