import { Button } from 'wild-ui/components/button';
import { TextArea } from 'wild-ui/components/fields';
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from 'wild-ui/components/surfaces';

export function ReviewNotesDrawer({ open, filePath, note, onChange, onClose }) {
  if (!open) return null;

  return (
    <Card className="notes-drawer" density="flush" role="region" aria-label="审查备注">
      <CardHeader className="notes-drawer-heading">
        <div className="notes-drawer-title-group">
          <CardTitle as="h3">审查备注</CardTitle>
          <Badge tone="info">LOCAL</Badge>
          <CardDescription className="notes-drawer-path">
            {filePath || '未选择文件'} · 仅保存在本机 localStorage，不写入仓库
          </CardDescription>
        </div>
        <div className="notes-drawer-actions">
          {note ? (
            <Button
              size="xs"
              variant="quiet"
              disabled={!filePath}
              onClick={() => onChange('')}
            >
              清空
            </Button>
          ) : null}
          <Button size="xs" variant="secondary" onClick={onClose} aria-label="收起审查备注">
            收起
          </Button>
        </div>
      </CardHeader>
      <CardContent className="notes-drawer-content">
        <div className="notes-drawer-field">
          <TextArea
            label="审查备注"
            value={note}
            onChange={event => onChange(event.target.value)}
            disabled={!filePath}
            placeholder={
              filePath
                ? '记录此文件的审查意见、风险点或待确认问题……'
                : '选择一个文件后即可添加本地备注'
            }
            rows={3}
          />
        </div>
      </CardContent>
    </Card>
  );
}

export default ReviewNotesDrawer;
