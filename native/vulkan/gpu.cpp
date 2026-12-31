// A persistent, windowless Vulkan device. The native host supplies the same
// projected triangles as the web adapters and reads one RGBA8 frame per request.
#define VULKAN_HPP_ENABLE_DYNAMIC_LOADER_TOOL 0
#include <cstdio>
#include <vulkan/vulkan_raii.hpp>

#include "draw.hpp"
#include "scene.hpp"
namespace r = vk::raii;
namespace {
struct Header {
  uint32_t side, count, batches, blocks, width, height, upload, version;
};
static_assert(sizeof(Header) == 32);
using namespace paint;
constexpr uint32_t vertex[] =
#include "vert.inc"
    ;
constexpr uint32_t fragment[] =
#include "frag.inc"
    ;
constexpr uint32_t strokeVertex[] =
#include "stroke-vert.inc"
    ;
constexpr uint32_t strokeFragment[] =
#include "stroke-frag.inc"
    ;
constexpr auto color = vk::Format::eR8G8B8A8Srgb, depth = vk::Format::eD32Sfloat;
using Use = vk::ImageUsageFlagBits;
using Layout = vk::ImageLayout;
using Stage = vk::PipelineStageFlagBits;
using Access = vk::AccessFlagBits;
using Memory = vk::MemoryPropertyFlagBits;
using Aspect = vk::ImageAspectFlagBits;
using Op = vk::AttachmentLoadOp;
using Store = vk::AttachmentStoreOp;
struct Allocator {
  const r::Device& device;
  vk::PhysicalDeviceMemoryProperties props;
  r::DeviceMemory allocate(vk::MemoryRequirements need, vk::MemoryPropertyFlags flags) {
    for (uint32_t i = 0; i < props.memoryTypeCount; ++i)
      if ((need.memoryTypeBits & (1u << i)) && (props.memoryTypes[i].propertyFlags & flags) == flags)
        return device.allocateMemory({need.size, i});
    throw std::runtime_error("No suitable GPU memory");
  }
};
struct Buffer {
  r::DeviceMemory memory{nullptr};
  r::Buffer buffer;
  Buffer(Allocator& a, uint32_t size, vk::BufferUsageFlags usage)
      : buffer(a.device, vk::BufferCreateInfo({}, size, usage)) {
    memory = a.allocate(buffer.getMemoryRequirements(), Memory::eHostVisible | Memory::eHostCoherent);
    buffer.bindMemory(*memory, 0);
  }
};
struct Attachment {
  r::DeviceMemory memory{nullptr};
  r::Image image;
  r::ImageView view{nullptr};
  vk::ImageSubresourceRange range;
  Attachment(Allocator& a, vk::Format format, vk::ImageUsageFlags usage, Aspect aspect, uint32_t width, uint32_t height)
      : image(a.device, vk::ImageCreateInfo({}, vk::ImageType::e2D, format, {width, height, 1}, 1, 1,
                                            vk::SampleCountFlagBits::e1, vk::ImageTiling::eOptimal, usage)),
        range(aspect, 0, 1, 0, 1) {
    memory = a.allocate(image.getMemoryRequirements(), Memory::eDeviceLocal);
    image.bindMemory(*memory, 0);
    view = a.device.createImageView({{}, *image, vk::ImageViewType::e2D, format, {}, range});
  }
};
int render(bool test) {
  r::Context context(vkGetInstanceProcAddr);
  vk::ApplicationInfo app("Annotate", 1, nullptr, 0, VK_API_VERSION_1_3);
  r::Instance instance(context, vk::InstanceCreateInfo({}, &app));
  auto devices = instance.enumeratePhysicalDevices();
  auto& physical = devices.at(0);
  uint32_t family = 0;
  for (auto prop : physical.getQueueFamilyProperties()) {
    if (prop.queueFlags & vk::QueueFlagBits::eGraphics) break;
    ++family;
  }
  float priority = 1;
  vk::DeviceQueueCreateInfo q({}, family, 1, &priority);
  vk::PhysicalDeviceDynamicRenderingFeatures dynamic(true);
  vk::DeviceCreateInfo info({}, q);
  info.pNext = &dynamic;
  const char* portability = "VK_KHR_portability_subset";
  for (auto& e : physical.enumerateDeviceExtensionProperties())
    if (std::strcmp(e.extensionName, portability) == 0) info.setPEnabledExtensionNames(portability);
  r::Device device(physical, info);
  auto queue = device.getQueue(family, 0);
  Allocator a{device, physical.getMemoryProperties()};
  std::unique_ptr<Attachment> target, depthTarget, texture, scratch, keys[2];
  constexpr auto packed = vk::Format::eR8G8B8A8Unorm;
  std::unique_ptr<Buffer> readback, uniforms;
  uint32_t previousSide = 0, previousHeight = 0, previousVersion = 0, previousBlocks = 0;
  auto vert = device.createShaderModule({{}, sizeof(vertex), vertex});
  auto frag = device.createShaderModule({{}, sizeof(fragment), fragment});
  vk::PipelineShaderStageCreateInfo stages[] = {{{}, vk::ShaderStageFlagBits::eVertex, *vert, "main"},
                                                {{}, vk::ShaderStageFlagBits::eFragment, *frag, "main"}};
  vk::VertexInputBindingDescription binding(0, sizeof(GpuVertex));
  std::array<vk::VertexInputAttributeDescription, 8> attributes{};
  for (uint32_t i = 0; i < 8; ++i) attributes[i] = {i, 0, vk::Format::eR32G32B32A32Sfloat, i * 16};
  vk::PipelineVertexInputStateCreateInfo input({}, binding, attributes);
  vk::PipelineInputAssemblyStateCreateInfo assembly({}, vk::PrimitiveTopology::eTriangleList);
  vk::DynamicState states[] = {vk::DynamicState::eViewport, vk::DynamicState::eScissor};
  vk::PipelineDynamicStateCreateInfo dynamicState({}, states);
  vk::PipelineViewportStateCreateInfo area;
  area.viewportCount = area.scissorCount = 1;
  vk::PipelineRasterizationStateCreateInfo raster;
  raster.lineWidth = 1;
  vk::PipelineMultisampleStateCreateInfo samples;
  vk::PipelineDepthStencilStateCreateInfo compare({}, true, true, vk::CompareOp::eLess);
  vk::PipelineColorBlendAttachmentState mask;
  mask.colorWriteMask = vk::ColorComponentFlags(15);
  vk::PipelineColorBlendStateCreateInfo blend({}, false, vk::LogicOp::eCopy, mask);
  auto sampler = device.createSampler(vk::SamplerCreateInfo{});
  constexpr auto imageType = vk::DescriptorType::eCombinedImageSampler,
                 blockType = vk::DescriptorType::eUniformBufferDynamic;
  vk::DescriptorSetLayoutBinding entries[] = {{0, imageType, 1, vk::ShaderStageFlagBits::eFragment},
                                              {1, blockType, 1, vk::ShaderStageFlagBits::eFragment},
                                              {2, imageType, 1, vk::ShaderStageFlagBits::eFragment}};
  auto bindings = device.createDescriptorSetLayout({{}, entries});
  vk::DescriptorPoolSize sizes[] = {{imageType, 4}, {blockType, 2}};
  auto descriptors = device.createDescriptorPool({vk::DescriptorPoolCreateFlagBits::eFreeDescriptorSet, 2, sizes});
  vk::DescriptorSetLayout layouts[] = {*bindings, *bindings};
  auto sets = device.allocateDescriptorSets({*descriptors, layouts});
  vk::PushConstantRange control(vk::ShaderStageFlagBits::eFragment, 0, 4);
  auto layout = device.createPipelineLayout({{}, *bindings, control});
  vk::PipelineRenderingCreateInfo rendering(0, color, depth);
  vk::GraphicsPipelineCreateInfo desc({}, stages, &input, &assembly, nullptr, &area, &raster, &samples, &compare,
                                      &blend, &dynamicState, *layout);
  desc.pNext = &rendering;
  auto pipeline = device.createGraphicsPipeline(nullptr, desc);
  rendering.setColorAttachmentFormats(packed);
  auto selectDepth = device.createGraphicsPipeline(nullptr, desc);
  rendering.setColorAttachmentFormats(color);
  compare.depthWriteEnable = false;
  mask.blendEnable = true;
  mask.srcColorBlendFactor = mask.srcAlphaBlendFactor = vk::BlendFactor::eOneMinusDstAlpha;
  mask.dstColorBlendFactor = mask.dstAlphaBlendFactor = vk::BlendFactor::eOne;
  auto transparent = device.createGraphicsPipeline(nullptr, desc);
  compare.depthCompareOp = vk::CompareOp::eEqual;
  auto under = device.createGraphicsPipeline(nullptr, desc);
  // Pixel-space strokes share the queue, dynamic viewport and readback path,
  // but use premultiplied display colors, not the scene's linear-light pass.
  auto sv = device.createShaderModule({{}, sizeof(strokeVertex), strokeVertex});
  auto sf = device.createShaderModule({{}, sizeof(strokeFragment), strokeFragment});
  stages[0].module = *sv;
  stages[1].module = *sf;
  vk::PushConstantRange extent(vk::ShaderStageFlagBits::eVertex, 0, 8);
  auto waveLayout = device.createPipelineLayout({{}, nullptr, extent});
  desc.layout = *waveLayout;
  binding.stride = sizeof(annotate::Stroke);
  binding.inputRate = vk::VertexInputRate::eInstance;
  attributes[1].format = vk::Format::eR32Sfloat;
  attributes[2].format = vk::Format::eR8G8B8A8Unorm;
  attributes[2].offset = 20;
  input.vertexAttributeDescriptionCount = 3;
  assembly.topology = vk::PrimitiveTopology::eTriangleStrip;
  compare.depthTestEnable = false;
  rendering.setColorAttachmentFormats(packed);
  mask.srcColorBlendFactor = mask.srcAlphaBlendFactor = vk::BlendFactor::eOne;
  mask.dstColorBlendFactor = mask.dstAlphaBlendFactor = vk::BlendFactor::eOneMinusSrcAlpha;
  auto wavePipeline = device.createGraphicsPipeline(nullptr, desc);
  auto pool = device.createCommandPool({vk::CommandPoolCreateFlagBits::eResetCommandBuffer, family});
  auto commands = device.allocateCommandBuffers({*pool, vk::CommandBufferLevel::ePrimary, 1});
  auto& cmd = commands.front();
  std::unique_ptr<Buffer> vertices;
  uint32_t capacity = 0;
  int trial = 0;
  for (;;) {
    Header h{};
    uint32_t length = 0;
    Stream fixture;
    annotate::Stroke stroke{10, 32.5f, 150, 32.5f, 3, 0x800000ff};
    if (test && trial == 3) h = {161, 1, 0, 0, 0, 65, 0, 2};
    else if (test) {
      Scene scene;
      scene.images.resize(1);
      auto& image = scene.images.front();
      image.width = image.height = 1;
      image.rgba = {255, 0, 0, 128};
      scene.materials.resize(2);
      scene.materials[0].unlit = true;
      scene.materials[1].unlit = true;
      scene.materials[1].mode = Mode::blend;
      scene.materials[1].base.image = &image;
      mesh::Vertex tri[] = {{{-1, -1, .25f}, 1, 1, 1}, {{1, -1, .25f}, 1, 1, 1}, {{0, 1, .25f}, 1, 1, 1},
                            {{-1, -1, .75f}, 0, 0, 1}, {{1, -1, .75f}, 0, 0, 1}, {{0, 1, .75f}, 0, 0, 1}};
      // Two panes exchange depth across the center. Repeat in reverse
      // submission order, keeping material, geometry and coverage paired.
      if (trial) {
        scene.materials[0].mode = Mode::blend;
        scene.materials[0].alpha = .5f;
        tri[1].p.z = tri[3].p.z = .75f;
        tri[4].p.z = .25f;
        tri[2].p.z = tri[5].p.z = .5f;
        if (trial == 2) std::swap_ranges(tri, tri + 3, tri + 3);
      }
      for (int i = 0; i < 6; ++i) scene.add({}, (i < 3) != (trial == 2) ? 1 : 0);
      fixture.prepare(scene, tri, tri, 0, 0, 0, 0);
      h = {375, 9, 3, 3, 1, 1, 1, 1};
    } else {
      if (!std::fread(&length, 4, 1, stdin)) return 0;
      if (length < sizeof(h) || length > 128000000 || std::fread(&h, sizeof(h), 1, stdin) != 1) return 2;
    }
    const bool wave = h.version == 2;
    if (!h.side || h.side > 4096) return 2;
    if (wave) {
      if (!h.height || h.height > 4096 || h.count > 5000000 || h.batches || h.blocks || h.upload || h.width) return 2;
    } else if (h.version != 1 || h.count > 3000003 || h.count % 3 || h.batches > h.count / 3 || !h.blocks ||
               h.blocks > 1000000 || !h.width || h.width > 8192 || !h.height || h.height > 8192 || h.upload > 1)
      return 2;
    uint32_t size = h.count * (wave ? sizeof(annotate::Stroke) : sizeof(GpuVertex)),
             blockBytes = h.blocks * sizeof(Block), imageBytes = h.width * h.height * 4;
    if (!test && length != sizeof(h) + size + h.batches * sizeof(Batch) + h.upload * (blockBytes + imageBytes))
      return 2;
    if (!wave && !h.upload && h.blocks != previousBlocks) return 2;
    uint32_t width = h.side, height = wave ? h.height : h.side, bytes = width * height * 4;
    if (previousSide != width || previousHeight != height || previousVersion != h.version) {
      previousHeight = height;
      previousVersion = h.version;
      target = std::make_unique<Attachment>(a, wave ? packed : color, Use::eColorAttachment | Use::eTransferSrc,
                                            Aspect::eColor, width, height);
      depthTarget = std::make_unique<Attachment>(a, depth, Use::eDepthStencilAttachment, Aspect::eDepth, width, height);
      readback = std::make_unique<Buffer>(a, bytes, vk::BufferUsageFlagBits::eTransferDst);
      previousSide = width;
      scratch.reset();
      for (auto& key : keys) key.reset();
    }
    auto& frame = *target;
    auto& z = *depthTarget;
    auto& output = *readback;
    vk::Rect2D rect({0, 0}, {width, height});
    auto read = [&](void* dst, const void* fixtureData, size_t n) {
      if (!n) return;
      if (test) std::memcpy(dst, fixtureData, n);
      else if (std::fread(dst, 1, n, stdin) != n) throw std::runtime_error("Incomplete frame");
    };
    auto fill = [&](Buffer& dst, const void* data, uint32_t n) {
      if (!n) return;
      read(dst.memory.mapMemory(0, n), data, n);
      dst.memory.unmapMemory();
    };
    if (!vertices || capacity < size) {
      capacity = std::max(size, 128u);
      vertices = std::make_unique<Buffer>(a, capacity, vk::BufferUsageFlagBits::eVertexBuffer);
    }
    fill(*vertices, wave ? static_cast<const void*>(&stroke) : fixture.vertices.data(), size);
    std::vector<Batch> draws(h.batches);
    read(draws.data(), fixture.batches.data(), draws.size() * sizeof(Batch));
    uint32_t cursor = 0;
    for (auto draw : draws) {
      if (draw.first != cursor || draw.count % 3 || !draw.count || draw.count > h.count - cursor ||
          draw.material >= h.blocks || draw.blend > 1)
        return 2;
      cursor += draw.count;
    }
    if (!wave && cursor != h.count) return 2;
    cmd.begin(vk::CommandBufferBeginInfo{});
    auto transition = [&](Attachment& t, Layout old, Layout next, vk::AccessFlags src, Access dst, Stage before,
                          Stage after) {
      vk::ImageMemoryBarrier barrier(src, dst, old, next, VK_QUEUE_FAMILY_IGNORED, VK_QUEUE_FAMILY_IGNORED, *t.image,
                                     t.range);
      cmd.pipelineBarrier(before, after, {}, nullptr, nullptr, barrier);
    };
    std::unique_ptr<Buffer> staging;
    if (h.upload) {
      previousBlocks = h.blocks;
      uniforms = std::make_unique<Buffer>(a, blockBytes, vk::BufferUsageFlagBits::eUniformBuffer);
      fill(*uniforms, fixture.blocks.data(), blockBytes);
      staging = std::make_unique<Buffer>(a, imageBytes, vk::BufferUsageFlagBits::eTransferSrc);
      fill(*staging, fixture.atlas.data(), imageBytes);
      texture = std::make_unique<Attachment>(a, vk::Format::eR8G8B8A8Unorm, Use::eTransferDst | Use::eSampled,
                                             Aspect::eColor, h.width, h.height);
      transition(*texture, Layout::eUndefined, Layout::eTransferDstOptimal, {}, Access::eTransferWrite,
                 Stage::eTopOfPipe, Stage::eTransfer);
      vk::BufferImageCopy region(0, 0, 0, {Aspect::eColor, 0, 0, 1}, {}, {h.width, h.height, 1});
      cmd.copyBufferToImage(*staging->buffer, *texture->image, Layout::eTransferDstOptimal, region);
      transition(*texture, Layout::eTransferDstOptimal, Layout::eShaderReadOnlyOptimal, Access::eTransferWrite,
                 Access::eShaderRead, Stage::eTransfer, Stage::eFragmentShader);
    }
    auto passes = wave ? std::vector<Pass>{} : plan(draws);
    const bool oit = passes.size() > 1;
    if (oit && !scratch) {
      scratch = std::make_unique<Attachment>(a, depth, Use::eDepthStencilAttachment, Aspect::eDepth, width, height);
      for (auto& key : keys)
        key = std::make_unique<Attachment>(a, packed, Use::eColorAttachment | Use::eSampled, Aspect::eColor, width,
                                           height);
    }
    for (uint32_t i = 0; i < (wave ? 0u : oit ? 2u : 1u); ++i) {
      if (oit)
        transition(*keys[i], Layout::eUndefined, Layout::eShaderReadOnlyOptimal, {}, Access::eShaderRead,
                   Stage::eTopOfPipe, Stage::eFragmentShader);
      vk::DescriptorImageInfo atlas(*sampler, *texture->view, Layout::eShaderReadOnlyOptimal);
      vk::DescriptorImageInfo key(*sampler, oit ? *keys[i]->view : *texture->view, Layout::eShaderReadOnlyOptimal);
      vk::DescriptorBufferInfo block(*uniforms->buffer, 0, sizeof(Block));
      auto set = *sets[i];
      vk::WriteDescriptorSet writes[] = {{set, 0, 0, 1, imageType, &atlas},
                                         {set, 1, 0, 1, blockType, nullptr, &block},
                                         {set, 2, 0, 1, imageType, &key}};
      device.updateDescriptorSets(writes, nullptr);
    }
    transition(frame, Layout::eUndefined, Layout::eColorAttachmentOptimal, {}, Access::eColorAttachmentWrite,
               Stage::eTopOfPipe, Stage::eColorAttachmentOutput);
    transition(z, Layout::eUndefined, Layout::eDepthStencilAttachmentOptimal, {}, Access::eDepthStencilAttachmentWrite,
               Stage::eTopOfPipe, Stage::eEarlyFragmentTests);
    if (oit)
      transition(*scratch, Layout::eUndefined, Layout::eDepthStencilAttachmentOptimal, {},
                 Access::eDepthStencilAttachmentWrite, Stage::eTopOfPipe, Stage::eEarlyFragmentTests);
    cmd.setViewport(0, vk::Viewport(0, 0, float(width), float(height), 0, 1));
    cmd.setScissor(0, rect);
    vk::DeviceSize zero = 0;
    cmd.bindVertexBuffers(0, *vertices->buffer, zero);
    if (wave) {
      vk::RenderingAttachmentInfo c(*frame.view, Layout::eColorAttachmentOptimal, {}, {}, Layout::eUndefined,
                                    Op::eClear, Store::eStore, vk::ClearColorValue(std::array<float, 4>{}));
      vk::RenderingAttachmentInfo d(*z.view, Layout::eDepthStencilAttachmentOptimal, {}, {}, Layout::eUndefined,
                                    Op::eDontCare, Store::eDontCare);
      cmd.beginRendering({{}, rect, 1, 0, c, &d});
      cmd.bindPipeline(vk::PipelineBindPoint::eGraphics, *wavePipeline);
      std::array<float, 2> dimensions{float(width), float(height)};
      cmd.pushConstants<float>(*waveLayout, vk::ShaderStageFlagBits::eVertex, 0, dimensions);
      cmd.draw(4, h.count, 0, 0);
      cmd.endRendering();
    }
    for (auto [phase, readIndex, writeIndex] : passes) {
      const bool peel = phase == firstDepth || phase == nextDepth;
      auto& dst = peel ? *keys[writeIndex] : frame;
      auto& depthBuffer = peel ? *scratch : z;
      if (peel)
        transition(dst, Layout::eShaderReadOnlyOptimal, Layout::eColorAttachmentOptimal, Access::eShaderRead,
                   Access::eColorAttachmentWrite, Stage::eFragmentShader, Stage::eColorAttachmentOutput);
      auto load = phase >= composite ? Op::eLoad : Op::eClear;
      using Clear = std::array<float, 4>;
      auto bg = peel ? Clear{1, 1, 1, 1} : phase == solid ? Clear{.00719441f, .01002283f, .0173891f, 1} : Clear{};
      vk::RenderingAttachmentInfo c(*dst.view, Layout::eColorAttachmentOptimal, {}, {}, Layout::eUndefined, load,
                                    Store::eStore, vk::ClearColorValue(bg));
      vk::RenderingAttachmentInfo d(*depthBuffer.view, Layout::eDepthStencilAttachmentOptimal, {}, {},
                                    Layout::eUndefined, load, peel ? Store::eDontCare : Store::eStore,
                                    vk::ClearDepthStencilValue(1, 0));
      cmd.beginRendering({{}, rect, 1, 0, c, &d});
      cmd.bindPipeline(vk::PipelineBindPoint::eGraphics, peel                 ? *selectDepth
                                                         : phase == composite ? *transparent
                                                         : phase == finish    ? *under
                                                                              : *pipeline);
      cmd.pushConstants<uint32_t>(*layout, vk::ShaderStageFlagBits::eFragment, 0, phase);
      for (auto draw : draws) {
        if (bool(draw.blend) != (peel || phase == composite)) continue;
        uint32_t offset = draw.material * sizeof(Block);
        cmd.bindDescriptorSets(vk::PipelineBindPoint::eGraphics, *layout, 0, *sets[readIndex], offset);
        cmd.draw(draw.count, 1, draw.first, 0);
      }
      cmd.endRendering();
      if (peel)
        transition(dst, Layout::eColorAttachmentOptimal, Layout::eShaderReadOnlyOptimal, Access::eColorAttachmentWrite,
                   Access::eShaderRead, Stage::eColorAttachmentOutput, Stage::eFragmentShader);
      if (oit) {
        vk::MemoryBarrier reuse(Access::eColorAttachmentWrite | Access::eDepthStencilAttachmentWrite,
                                Access::eColorAttachmentRead | Access::eColorAttachmentWrite |
                                    Access::eDepthStencilAttachmentRead | Access::eDepthStencilAttachmentWrite);
        cmd.pipelineBarrier(Stage::eAllGraphics, Stage::eAllGraphics, {}, reuse, nullptr, nullptr);
      }
    }
    transition(frame, Layout::eColorAttachmentOptimal, Layout::eTransferSrcOptimal, Access::eColorAttachmentWrite,
               Access::eTransferRead, Stage::eColorAttachmentOutput, Stage::eTransfer);
    vk::BufferImageCopy copy(0, 0, 0, {Aspect::eColor, 0, 0, 1}, {}, {width, height, 1});
    cmd.copyImageToBuffer(*frame.image, Layout::eTransferSrcOptimal, *output.buffer, copy);
    vk::MemoryBarrier host(Access::eTransferWrite, Access::eHostRead);
    cmd.pipelineBarrier(Stage::eTransfer, Stage::eHost, {}, host, nullptr, nullptr);
    cmd.end();
    vk::SubmitInfo submit;
    submit.setCommandBuffers(*cmd);
    queue.submit(submit);
    queue.waitIdle();
    auto pixels = static_cast<unsigned char*>(output.memory.mapMemory(0, bytes));
    // ImageData takes straight alpha; the GPU blends premultiplied strokes.
    if (wave)
      for (size_t j = 0; j < bytes; j += 4) {
        auto alpha = pixels[j + 3];
        if (alpha && alpha < 255)
          for (int i = 0; i < 3; ++i) pixels[j + i] = uint8_t(std::min(255, (pixels[j + i] * 255 + alpha / 2) / alpha));
      }
    auto center = pixels + 4 * (width * height / 2);
    bool ok = pixels[0] < 30 && std::abs(center[0] - 188) <= 2 && center[1] < 2 && std::abs(center[2] - 187) <= 2 &&
              center[3] == 255;
    if (wave) ok = center[0] == 255 && center[3] == 128 && pixels[3] == 0;
    else if (trial) {
      auto left = center - 40 * 4, right = center + 40 * 4;
      ok = std::abs(left[0] - 188) < 3 && std::abs(left[2] - 138) < 3 && std::abs(right[0] - 138) < 3 &&
           std::abs(right[2] - 188) < 3;
    }
    if (!test) {
      std::fwrite(pixels, 1, bytes, stdout);
      std::fflush(stdout);
    }
    output.memory.unmapMemory();
    if (test && !ok) return 4 + trial;
    if (test && ++trial == 4) return 0;
    cmd.reset();
  }
}
}  // namespace
int main(int argc, char**) {
  try {
    return render(argc > 1);
  } catch (const std::exception& e) {
    std::fprintf(stderr, "%s\n", e.what());
    return 1;
  }
}
