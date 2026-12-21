/** @jsxImportSource @openrin/jsx */
import { describe, expect, test } from "bun:test";
import { renderHtmlDocument } from "@openrin/jsx";
import {
  Avatar,
  Badge,
  Column,
  Container,
  Grid,
  Icon,
  type IconNode,
  Masonry,
  Row,
  Surface,
  Text,
} from "../index.ts";

describe("@openrin/ui/ssr layout and UI primitives", () => {
  test("renders semantic layout and surface primitives without utility bloat", async () => {
    const html = await renderHtmlDocument(
      <Container size="md">
        <Column gap={4}>
          <Row gap={3} align="center" justify="between" wrap>
            <Avatar name="Alice" size="sm" />
            <Text as="h2" size="lg" weight="semibold" tone="accent">
              Title
            </Text>
            <Badge tone="muted">Tag</Badge>
          </Row>
          <Grid cols={2} gap={4}>
            <Surface variant="elevated" padding="md" interactive>
              Card 1
            </Surface>
            <Surface variant="flat" padding="sm">
              Card 2
            </Surface>
          </Grid>
          <Masonry cols={2}>
            <Surface>Item</Surface>
          </Masonry>
        </Column>
      </Container>,
    );

    expect(html).toContain('class="rin-container" data-size="md"');
    expect(html).toContain('class="rin-column" data-gap="4"');
    expect(html).toContain(
      'class="rin-row" data-gap="3" data-align="center" data-justify="between" data-wrap="true"',
    );
    expect(html).toContain('class="rin-avatar" data-size="sm"');
    expect(html).toContain('class="rin-badge" data-tone="muted"');
    expect(html).toContain('class="rin-grid" data-cols="2" data-gap="4"');
    expect(html).toContain(
      'class="rin-surface" data-variant="elevated" data-padding="md" data-interactive="true"',
    );
    expect(html).toContain('class="rin-masonry" data-cols="2"');
  });

  test("memoizes Icon inner markup and escapes primitive passthrough attributes", () => {
    const sampleIcon: IconNode = [
      ["path", { d: "M12 2L2 22h20L12 2z" }],
      ["circle", { cx: 12, cy: 16, r: 1 }],
    ];
    const html1 = renderHtmlDocument(<Icon icon={sampleIcon} size={18} />);
    const html2 = renderHtmlDocument(<Icon icon={sampleIcon} size={20} aria-label="Warning" />);
    expect(html1).toContain('<path d="M12 2L2 22h20L12 2z"></path>');
    expect(html1).toContain('<circle cx="12" cy="16" r="1"></circle>');
    expect(html1).toContain('aria-hidden="true"');
    expect(html2).toContain('aria-label="Warning"');
    expect(html2).not.toContain('aria-hidden="true"');

    const escaped = renderHtmlDocument(
      <Row class='a"b' data-active data-id="x&y">
        <Avatar name="<Alice>" />
      </Row>,
    );
    expect(escaped).toContain('class="rin-row a&quot;b"');
    expect(escaped).toContain('data-active=""');
    expect(escaped).toContain('data-id="x&amp;y"');
    expect(escaped).toContain("&lt;");
  });

  test("renders Badge variants and explicit dot control while keeping default markup minimal", () => {
    const defaultHtml = renderHtmlDocument(<Badge tone="muted">Tag</Badge>);
    expect(defaultHtml).toContain('class="rin-badge" data-tone="muted"');
    expect(defaultHtml).not.toContain("data-variant=");
    expect(defaultHtml).not.toContain("data-dot=");

    const dotHtml = renderHtmlDocument(
      <Badge variant="dot" tone="success">
        Active
      </Badge>,
    );
    expect(dotHtml).toContain('class="rin-badge" data-tone="success" data-variant="dot"');

    const counterHtml = renderHtmlDocument(
      <Badge variant="counter" tone="warning">
        3
      </Badge>,
    );
    expect(counterHtml).toContain('class="rin-badge" data-tone="warning" data-variant="counter"');

    const noDotHtml = renderHtmlDocument(
      <Badge tone="danger" dot={false}>
        -5
      </Badge>,
    );
    expect(noDotHtml).toContain('class="rin-badge" data-tone="danger" data-dot="false"');
  });
});
