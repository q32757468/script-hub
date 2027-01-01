import { useEffect, useRef, useState } from "react";
import { Button, Input } from "./ui";

export function EnvironmentEditor({
  value,
  onChange,
}: {
  value: Record<string, string>;
  onChange: (value: Record<string, string>) => void;
}) {
  const [rows, setRows] = useState<[string, string][]>(() =>
    Object.entries(value),
  );
  const signature = JSON.stringify(value);
  const previous = useRef(signature);

  useEffect(() => {
    if (signature !== previous.current) {
      setRows(Object.entries(value));
      previous.current = signature;
    }
  }, [signature, value]);

  function update(next: [string, string][]) {
    setRows(next);
    const result = Object.fromEntries(next.filter(([key]) => key));
    previous.current = JSON.stringify(result);
    onChange(result);
  }

  return (
    <div className="environment-editor">
      {rows.map(([key, val], index) => (
        <div className="env-row" key={index}>
          <Input
            aria-label={`环境变量 ${index + 1} 名称`}
            placeholder="名称，例如 PATH"
            value={key}
            className="text-[12px]"
            onChange={(e) =>
              update(
                rows.map((row, i) =>
                  i === index ? [e.target.value, val] : row,
                ),
              )
            }
          />
          <Input
            aria-label={`环境变量 ${index + 1} 值`}
            placeholder="值，支持 ${变量}"
            value={val}
            className="text-[12px]"
            onChange={(e) =>
              update(
                rows.map((row, i) =>
                  i === index ? [key, e.target.value] : row,
                ),
              )
            }
          />
          <Button
            icon="trash"
            aria-label={`移除环境变量 ${index + 1}`}
            onClick={() => update(rows.filter((_, i) => i !== index))}
          />
        </div>
      ))}
      {rows.some(
        ([k], i) => k && rows.findIndex(([other]) => other === k) !== i,
      ) && <p className="inline-error">名称重复，仅最后一项会保存，请修改。</p>}
      <Button
        icon="plus"
        variant="text"
        size="text"
        onClick={() => update([...rows, ["", ""]])}
      >
        添加环境变量
      </Button>
    </div>
  );
}
