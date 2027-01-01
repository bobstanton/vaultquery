import type { ReplaceRangeEdit } from '../EditPlanner';
import type { HeadingRow, ListItemRow, TaskRow } from '../Services/ContentLocationService';

export type ObsidianEditIntent =
  | CreateNoteIntent
  | DeleteNoteIntent
  | { type: 'editNoteFile'; path: string; destination?: string; modified?: number }
  | ReplaceNoteBodyIntent
  | ReplaceNoteContentIntent
  | { type: 'editFrontmatterTags'; path: string; add?: string[]; changes?: Map<string, string | null> }
  | SetPropertyIntent
  | DeletePropertyIntent
  | ReplaceTaskIntent
  | DeleteTaskIntent
  | InsertTaskIntent
  | ReplaceHeadingIntent
  | DeleteHeadingIntent
  | InsertHeadingIntent
  | ReplaceListItemIntent
  | DeleteListItemIntent
  | InsertListItemIntent
  | RewriteTableIntent;

type CreateNoteIntent = {
  type: 'createNote';
  path: string;
  content: string;
};

type DeleteNoteIntent = {
  type: 'deleteNote';
  path: string;
};

type ReplaceNoteBodyIntent = {
  type: 'replaceNoteBody';
  path: string;
  content: string;
};

type ReplaceNoteContentIntent = {
  type: 'replaceNoteContent';
  path: string;
  content: string;
  baselineContent: string;
};

type SetPropertyIntent = {
  type: 'setProperty';
  arrayIndex?: number;
  previousKey?: string;
  path: string;
  key: string;
  value: string | string[];
  valueType: string | null;
};

type DeletePropertyIntent = {
  type: 'deleteProperty';
  arrayIndex?: number;
  path: string;
  key: string;
};

type ReplaceTaskIntent = {
  type: 'replaceTask';
  path: string;
  task: TaskRow;
};

type DeleteTaskIntent = {
  type: 'deleteTask';
  path: string;
  task: TaskRow;
};

type InsertTaskIntent = {
  type: 'insertTask';
  path: string;
  task: TaskRow;
};

type ReplaceHeadingIntent = {
  type: 'replaceHeading';
  path: string;
  heading: HeadingRow;
};

type DeleteHeadingIntent = {
  type: 'deleteHeading';
  path: string;
  heading: HeadingRow;
};

type InsertHeadingIntent = {
  type: 'insertHeading';
  path: string;
  heading: HeadingRow;
};

type ReplaceListItemIntent = {
  type: 'replaceListItem';
  path: string;
  listItem: ListItemRow;
};

type DeleteListItemIntent = {
  type: 'deleteListItem';
  path: string;
  listItem: ListItemRow;
};

type InsertListItemIntent = {
  type: 'insertListItem';
  path: string;
  listItem: ListItemRow;
};

type RewriteTableIntent = {
  type: 'rewriteTable';
  path: string;
  edit: ReplaceRangeEdit;
};
