import * as XLSX from 'xlsx';

// Export the complete filtered snapshot, including rows outside the visible page.
export function employeeWorkbook(rows: Array<{
  employee_code: string; employee_name: string; current_position?: string | null;
  status_label: string; type_label?: string; employment_label?: string; unit_label?: string; start_date?: string | null; birthday?: string | null;
}>) {
  return textWorkbook([
    ['員編','姓名','類別','正職／兼職','門市／單位','當前職位','狀態','到職日','生日'],
    ...rows.map(e=>[e.employee_code,e.employee_name,e.type_label||'',e.employment_label||'—',e.unit_label||'',e.current_position||'',e.status_label,e.start_date||'',e.birthday||''].map(String)),
  ],'員工篩選結果',[14,20,10,12,28,20,16,16,16]);
}

export function movementWorkbook(rows:Array<{
  employee_code:string;employee_name:string;store?:{store_name?:string}|null;
  type_label:string;movement_type:string;onboarding_is_pharmacist?:boolean|null;
  old_value?:string|null;new_label?:string|null;movement_date:string;display_notes?:string|null;
}>) {
 return textWorkbook([
  ['員編','姓名','任職門市','異動類型','是否藥師(入職)','舊值','新值','生效日期','備註'],
  ...rows.map(r=>[r.employee_code,r.employee_name,r.store?.store_name||'未指定門市',r.type_label,
   r.movement_type==='onboarding'?(r.onboarding_is_pharmacist==null?'未記錄':r.onboarding_is_pharmacist?'是':'否'):'—',
   r.old_value||'—',r.new_label||'—',r.movement_date,r.display_notes||'—']),
 ],'異動記錄',[16,20,24,20,20,20,24,16,60]);
}

function textWorkbook(rows:string[][],name:string,widths:number[]) {
  const sheet=XLSX.utils.aoa_to_sheet(rows);
  // Explicit text cells preserve leading zeroes and literal formula-like names.
  for (const address of Object.keys(sheet)) if (!address.startsWith('!')) {
    sheet[address].t='s';sheet[address].z='@';delete sheet[address].f;
  }
  sheet['!cols']=widths.map(wch=>({wch}));
  sheet['!autofilter']={ref:sheet['!ref']!};
  const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,sheet,name);
  return XLSX.write(book,{type:'array',bookType:'xlsx'});
}

// 員工主檔健檢：匯出目前篩選後的清單（逐筆一列）。
export function healthWorkbook(rows:Array<{item_label:string;employee_code:string;employee_name:string;store_label:string;detail:string;state:string;reason:string;basis?:string}>) {
 return textWorkbook([
  ['項目','員編','姓名','門市','說明','依據','狀態','不再提醒原因'],
  ...rows.map(r=>[r.item_label,r.employee_code,r.employee_name,r.store_label,r.detail,r.basis||'',r.state,r.reason].map(x=>String(x??''))),
 ],'主檔健檢',[30,14,16,28,70,18,18,40]);
}

// 員工管理「名單預覽」：彙總表＋明細表兩張工作表。
export function rosterPreviewWorkbook(summary:{headers:string[];rows:string[][];widths:number[]},detail:{headers:string[];rows:string[][];widths:number[]}) {
 const book=XLSX.utils.book_new();
 for (const [name,part] of [['彙總',summary],['明細',detail]] as const) {
  const sheet=XLSX.utils.aoa_to_sheet([part.headers,...part.rows.map(r=>r.map(x=>String(x??'')))]);
  for (const address of Object.keys(sheet)) if (!address.startsWith('!')) {sheet[address].t='s';sheet[address].z='@';delete sheet[address].f;}
  sheet['!cols']=part.widths.map(wch=>({wch}));
  sheet['!autofilter']={ref:sheet['!ref']!};
  XLSX.utils.book_append_sheet(book,sheet,name);
 }
 return XLSX.write(book,{type:'array',bookType:'xlsx'});
}

// 員工管理「門市人員列表」：一張工作表，每家門市一段標題列。
export function storeRosterWorkbook(rows:string[][],titleRows:number[],widths:number[]) {
 const sheet=XLSX.utils.aoa_to_sheet(rows);
 for (const address of Object.keys(sheet)) if (!address.startsWith('!')) {sheet[address].t='s';sheet[address].z='@';delete sheet[address].f;}
 sheet['!cols']=widths.map(wch=>({wch}));
 sheet['!merges']=titleRows.map(r=>({s:{r,c:0},e:{r,c:widths.length-1}}));
 const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,sheet,'門市人員列表');
 return XLSX.write(book,{type:'array',bookType:'xlsx'});
}
