---
title: Let an AI assistant work with your model
summary: Turn on assistants in Settings so an assistant on your computer can find elements, read their properties, isolate them in the view and draw walls, doors, windows, floors, levels and grids, through CadCraft Studio. Off until you turn it on.
section: tasks
order: 60
keywords: ai, assistant, mcp, script, automation, studio, find elements, isolate, properties, permissions, disconnect, activity, draw walls, add doors, add windows, families, furniture, parametric, levels, grids, floors, undo, save, command line, cli, headless, use with ai assistants
---

## What you will learn

How to let an AI assistant (any assistant that speaks MCP) look into the IFC model you have open and draw in it, what it can and cannot do, and how to stop it.

## What an assistant can do in BimCraft

| It asks to | What happens | Needs |
|---|---|---|
| Find elements | It gets a list of elements by class, storey, name or property value, as **Find** does | Read |
| Read properties | It gets one element's attributes, type, property sets and quantities, as **Properties** shows them | Read |
| Describe the model, list walls | It gets the levels, walls, doors, windows, rooms, floors, grids and columns, and each wall's ends, type and height | Read |
| Describe families, check a new one | It gets the families in the model and the starters, and the recipe format they are written in. A recipe it writes is tried before it is saved: errors, every size measured, every parameter changed to see what it moves, and a verdict against the sizes you asked for (see below) | Read |
| Isolate, see-through, hide or show | The 3D view changes as if you had used the {{ui:Show}} menu | Change the view and draw |
| Draw walls, doors, windows, floors, levels or grid lines | The model changes as if you had used the {{ui:Draw}} tools: walls join, rooms, floors and roofs follow | Change the view and draw |
| Make, change and place families | A family (a parametric door, window, piece of furniture or fixture) is kept in the model with its sizes, and opens in the family editor like your own. Changing one draws everything placed from it again. It is placed on a level or in a wall | Change the view and draw |
| Change a name or a property value | One element's Name, Description, Object type or Tag, or one property value. A value it shares with other elements is copied for it first; a value of its type changes only when the assistant says so, because every element of that type follows | Change the view and draw |
| Move, delete, change walls, doors and windows | Elements move or are deleted with what they host; walls drawn with the {{ui:Draw}} tools change by their ends or type, doors and windows by their place, size or type, and rooms and joins follow | Change the view and draw |
| Select elements, undo its own steps | Elements are picked in the view; its last step is taken back | Change the view and draw |
| Save | A new IFC file with every change, as {{ui:Save as IFC}} makes it (the original is never changed) | Save |
| Export USD | The open models as OpenUSD (.usda, .usdc or .usdz), as {{ui:USD}} on the toolbar writes it | Export |
| Render a picture, run the render queue | A picture of the 3D view, as the {{ui:Render}} dialog makes it with your Render settings unless it asks for others, or high-quality pictures added to the dialog's queue and rendered one after another (the queue needs WebGPU). Nothing in the model changes ([Render a picture](topic:render)) | Export |

Each change an assistant makes is one step in **Changes**, named "Assistant: …" (for example "Assistant: add 4 walls"), so {{key:Mod+Z}} takes back its whole action, and you can see whose step it was. In the window it cannot open files: you open the model; it works with the one that is open.

## When it makes a family

BimCraft gives the assistant a way of working and judges the result itself, so "checked" is not only the assistant's word:

1. It writes down what the family has to be before it makes it: each size, and where the number comes from. You said it, it follows from what you said, you agreed to it, it was measured in a model, it was judged from a picture, or the assistant chose it.
2. BimCraft measures the family and compares it with that list, to 1 mm. It also looks whether openings are really open, which way pipe connections face, and whether each placed one stands where it should. Each row is a **pass**, a **fail** or **unverified**.
3. It has three rounds to correct what fails. After that it has to stop and tell you what is still off.
4. A second look reads the family as saved, and measures what is placed from its shape in the model. Ask for a new assistant with only **Read** ticked for this, so that the one who made it does not check its own work.

**Unverified** means nothing was found wrong, but nothing confirms it either: a number from a photo, a size the assistant chose, or something no tool measures, such as "walnut" or "three drawers". Look at those yourself. A family is a pass only when every row is one. BimCraft can only compare with what the list says, so give the sizes that matter to you in numbers.

## Turn it on

Assistants reach BimCraft through CadCraft Studio on your computer; the plain browser has no way in.

1. Open {{ui:Settings}} and choose the **BimCraft** tab.
2. Under **Assistants**, tick **Let AI assistants and scripts use BimCraft**.
3. **Read** is ticked for you. Tick **Change the view and draw** too if the assistant may isolate and hide elements and draw, and **Save** if it may save the model as a new file.
4. Connect the assistant in Studio (Studio shows the address and the settings to paste into it).

## While an assistant is connected

A note at the top of the right panel says which assistant is connected and what it can do. Click {{ui:Disconnect}} to end its session at once; it has to connect again to continue.

**Activity**, under **Assistants** in Settings, lists every call the assistant made, newest first, with whether it worked.

:::tip
Ask in plain words, for example "isolate the external walls on Level 1", "which doors have no fire rating?", "draw a 6 by 4 metre room on Level 1 with a door in the south wall" or "make a bench family 400 deep and 450 high, in lengths of 1200 and 1800, and place one of each". The assistant finds the elements and shows them in your view, or draws them.
:::

## Without a window: scripts and the command line

The same drawing tools work on IFC files in folders you name, with no window open: CadCraft's MCP server and command line can start a new building or open an IFC file, describe it, add walls, doors, windows, floors, levels and grids, undo and save it as a new `.ifc` file. You decide which folders it may use and whether it may change or save anything.

## Turn it off

Untick **Let AI assistants and scripts use BimCraft**. Every assistant is disconnected straight away, and the setting is kept for next time.

## See also

- [Recipes for AI assistants](common:assistants-recipes): worked examples, each with the tools it calls.
- [Find elements by class, name or property](topic:find)
- [Hide, isolate and see through elements](topic:hide-and-isolate)
- [BimCraft settings](topic:settings)
