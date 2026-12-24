import { DATE_COLUMN_FORMATTERS } from '../utils/ResultFormatUtils';

export function getColumnWidth(key: string): number {
  if (DATE_COLUMN_FORMATTERS.has(key)) return 130;

  switch (key) {
    case 'id':
    case 'rowid':
    case 'row_index':
    case 'table_index':
    case 'level':
    case 'line_number':
    case 'array_index':
    case 'size':
      return 60;
    case 'completed':
      return 80;
    case 'priority':
    case 'value_type':
    case 'link_type':
      return 90;
    case 'key':
    case 'tag_name':
    case 'column_name':
    case 'table_name':
      return 120;
    case 'title':
    case 'link_text':
    case 'link_target':
      return 180;
    case 'path':
      return 220;
    case 'value':
    case 'task_text':
    case 'heading_text':
    case 'cell_value':
      return 250;
    case 'content':
      return 300;
    case 'tags':
      return 150;
    default:
      return 120;
  }
}
