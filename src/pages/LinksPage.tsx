import { useState } from "react";
import { call, desktop } from "../api";
import {
  Button,
  Card,
  ExpandableSearch,
  Icon,
  SortableList,
  SortableRow,
  type ActionMenuItem,
} from "../components/ui";
import type { Link, Snapshot } from "../domain";

export function LinksPage({
  data,
  busy,
  busyAction,
  canCreateLink,
  modalOpen,
  onNewLink,
  onOpenLinkDialog,
  onDeleteLink,
  onReorderLinks,
  work,
}: {
  data: Snapshot;
  busy: boolean;
  busyAction: string | null;
  canCreateLink: boolean;
  modalOpen: boolean;
  onNewLink: () => void;
  onOpenLinkDialog: (link: Link) => void;
  onDeleteLink: (link: Link) => void;
  onReorderLinks: (nextLinks: Link[]) => Promise<void>;
  work: (action: () => Promise<void>, actionKey?: string) => Promise<void>;
}) {
  const [linkQuery, setLinkQuery] = useState("");

  const isFilteringLinks = linkQuery.trim().length > 0;
  const canReorderLinks =
    desktop &&
    !busy &&
    !data.configError &&
    !modalOpen &&
    !isFilteringLinks &&
    data.config.links.length > 1;

  function buildLinkMenuItems(link: Link): ActionMenuItem[] {
    return [
      {
        id: "open",
        label: "打开",
        icon: "arrow",
        variant: "primary",
        disabled: busy || !desktop || !!data.configError,
        onSelect: () =>
          void work(
            () => call("open_link", { linkId: link.id }),
            `link:${link.id}:open`,
          ),
      },
      {
        id: "open-external",
        label: "在系统浏览器打开",
        icon: "external-link",
        disabled: busy || !desktop || !!data.configError,
        onSelect: () =>
          void work(
            () => call("open_link_external", { linkId: link.id }),
            `link:${link.id}:external`,
          ),
      },
      {
        id: "edit",
        label: "编辑",
        icon: "edit",
        dividerBefore: true,
        disabled: busy || !desktop || !!data.configError,
        onSelect: () => onOpenLinkDialog(link),
      },
      {
        id: "delete",
        label: "删除",
        icon: "trash",
        variant: "stop",
        dividerBefore: true,
        disabled: busy || !desktop || !!data.configError,
        onSelect: () => onDeleteLink(link),
      },
    ];
  }

  return (
    <Card className="task-list">
      <div className="section-title">
        <h2>
          快捷链接
          <span className="task-list-hint">
            {isFilteringLinks
              ? "搜索中暂不支持排序 · 右键链接可管理"
              : data.config.links.length > 1
                ? "拖动图标排序 · 右键链接可管理"
                : "右键链接可管理"}
          </span>
        </h2>
        <ExpandableSearch
          id="link-search"
          value={linkQuery}
          onChange={setLinkQuery}
          ariaLabel="搜索快捷链接"
          placeholder="搜索名称或网址…"
        />
      </div>
      <SortableList
        items={data.config.links}
        filter={
          isFilteringLinks
            ? (link) =>
                `${link.name} ${link.url}`
                  .toLowerCase()
                  .includes(linkQuery.trim().toLowerCase())
            : undefined
        }
        itemLabel="快捷链接"
        listLabel="快捷链接列表"
        reorderEnabled={canReorderLinks}
        onReorder={(nextLinks) =>
          work(() => onReorderLinks(nextLinks), "reorder-links")
        }
        empty={
          <div className="list-empty">
            <Icon name="links" size={30} />
            <strong>添加第一个快捷链接</strong>
            <p>
              本地服务后台或常用站点，一键以独立窗口打开，也可放到托盘菜单直达。
            </p>
            <Button icon="plus" disabled={!canCreateLink} onClick={onNewLink}>
              新增链接
            </Button>
          </div>
        }
        noMatch={<p className="empty-small">没有匹配的快捷链接</p>}
        renderItem={(link, { reorderEnabled, anyDragging }) => (
          <SortableRow
            key={link.id}
            id={link.id}
            name={link.name}
            icon="links"
            dragTitle="拖动调整链接顺序"
            className="link-row"
            reorderEnabled={reorderEnabled}
            contextMenuDisabled={busy || modalOpen || anyDragging}
            contextMenuItems={buildLinkMenuItems(link)}
            contextMenuLabel={`${link.name} 操作菜单`}
            titleAddon={
              link.showInTray && (
                <span title="在系统托盘菜单中显示" className="link-tray-tag">
                  托盘
                </span>
              )
            }
            subtitle={
              <code className="link-row-url" title={link.url}>
                {link.url}
              </code>
            }
            actions={
              <Button
                icon="arrow"
                loading={busyAction === `link:${link.id}:open`}
                disabled={busy || !desktop || !!data.configError}
                title={
                  !desktop ? "请在桌面应用中使用此功能" : "在独立窗口中打开"
                }
                aria-label={`打开 ${link.name}`}
                onClick={() =>
                  void work(
                    () => call("open_link", { linkId: link.id }),
                    `link:${link.id}:open`,
                  )
                }
              >
                打开
              </Button>
            }
          />
        )}
      />
    </Card>
  );
}
