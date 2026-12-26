import { ActionIcon, Button, Group, NativeSelect, Popover, SimpleGrid, Stack, TextInput } from "@mantine/core";
import { IconFilter } from "@tabler/icons-react";

export type TorrentFilterFields = {
 tracker?: string[];
 types?: string[];
 voices?: string[];
 video?: string[];
 year?: string[];
 quality?: string[];
 season?: string[];
};

const fields = [
 ["types", "Type"], ["tracker", "Tracker"], ["voices", "Audio"],
 ["video", "Video"], ["year", "Year"], ["quality", "Quality"], ["season", "Season"],
] as const;
type FilterKey = (typeof fields)[number][0];
export type TorrentFilters = Partial<Record<FilterKey | "include" | "exclude", string>>;

export function filterTorrents<T extends TorrentFilterFields & { title: string }>(items: T[], filters: TorrentFilters) {
 const include = filters.include?.trim().toLocaleLowerCase() || "";
 const exclude = filters.exclude?.trim().toLocaleLowerCase() || "";
 return items.filter((item) => {
  const title = item.title.toLocaleLowerCase();
  return title.includes(include) && (!exclude || !title.includes(exclude)) &&
   fields.every(([key]) => !filters[key] || item[key]?.includes(filters[key] as string));
 });
}

export function TorrentFiltersMenu(props: { items: TorrentFilterFields[]; value: TorrentFilters; onChange: (value: TorrentFilters) => void }) {
 const set = (key: keyof TorrentFilters, value: string) => props.onChange({ ...props.value, [key]: value });
 return <Popover position="bottom-end" width="min(420px, calc(100vw - 32px))" shadow="md" zIndex={400}>
  <Popover.Target><ActionIcon variant="default" size="input-sm" aria-label="Filters"><IconFilter size={18} /></ActionIcon></Popover.Target>
  <Popover.Dropdown><Stack gap="sm">
   <SimpleGrid cols={{ base: 1, xs: 2 }}>
    {fields.map(([key, label]) => {
     const options = [...new Set(props.items.flatMap((item) => item[key] ?? []))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
     return <NativeSelect key={key} label={label} value={props.value[key] ?? ""} disabled={!options.length} onChange={(event) => set(key, event.currentTarget.value)} data={[{ value: "", label: "All" }, ...options.map((value) => ({ value, label: value }))]} />;
    })}
   </SimpleGrid>
   <TextInput label="Title excludes" value={props.value.exclude ?? ""} onChange={(event) => set("exclude", event.currentTarget.value)} />
   <Group justify="end"><Button variant="subtle" size="xs" onClick={() => props.onChange({ include: props.value.include })}>Reset filters</Button></Group>
  </Stack></Popover.Dropdown>
 </Popover>;
}
