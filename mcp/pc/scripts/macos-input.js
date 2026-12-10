ObjC.import("ApplicationServices");
ObjC.import("CoreGraphics");

function run(args) {
  if (!$.AXIsProcessTrusted()) throw new Error("Accessibility permission is required.");
  const [action, first, second, button, count] = args;
  if (action === "key") {
    for (const down of [true, false]) {
      const event = $.CGEventCreateKeyboardEvent(null, Number(first), down);
      $.CGEventSetFlags(event, Number(second));
      $.CGEventPost(0, event);
    }
    return;
  }
  const point = $.CGPointMake(Number(first), Number(second));
  if (action === "move") {
    $.CGEventPost(0, $.CGEventCreateMouseEvent(null, 5, point, 0));
    return;
  }
  const [down, up, index] = { left: [1, 2, 0], right: [3, 4, 1], middle: [25, 26, 2] }[button];
  for (let click = 1; click <= Number(count); click++) {
    for (const kind of [down, up]) {
      const event = $.CGEventCreateMouseEvent(null, kind, point, index);
      $.CGEventSetIntegerValueField(event, 1, click);
      $.CGEventPost(0, event);
    }
  }
}
