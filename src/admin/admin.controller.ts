import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import type { Response } from 'express';
import type { AccessTokenPayload } from '../auth/types/jwt-payload';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminRoleGuard } from '../auth/guards/admin-role.guard';
import { AdminService } from './admin.service';
import { ConversationsService } from '../messaging/conversations.service';
import { CategoriesService } from '../categories/categories.service';
import { CreateCategoryDto } from '../categories/dto/create-category.dto';
import { UpdateCategoryDto } from '../categories/dto/update-category.dto';
import { BulkDeleteCategoriesDto } from './dto/bulk-delete-categories.dto';
import { BulkDeleteConversationsDto } from './dto/bulk-delete-conversations.dto';
import { CreateAdminArtisanDto } from './dto/create-admin-artisan.dto';
import { CreateAdminProductDto } from './dto/create-admin-product.dto';
import { UpdateProductSizingDto } from './dto/update-product-sizing.dto';
import { UpdateProductAudienceDto } from './dto/update-product-audience.dto';
import { BulkUpdateProductAudienceDto } from './dto/bulk-update-product-audience.dto';
import { CustomOrdersService } from '../custom-orders/custom-orders.service';
import { PerformanceAnalyticsService } from '../analytics/performance-analytics.service';
import { NotFoundException } from '@nestjs/common';
import {
  cloudinaryUrl,
  createMessageAttachmentMulterOptions,
  createMulterOptions,
} from '../upload/multer.config';

@Controller('admin')
@UseGuards(JwtAuthGuard, AdminRoleGuard)
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly conversations: ConversationsService,
    private readonly categories: CategoriesService,
    private readonly customOrders: CustomOrdersService,
    private readonly analytics: PerformanceAnalyticsService,
  ) {}

  @Get('dashboard')
  dashboard() {
    return this.admin.dashboard();
  }

  @Get('messages')
  listMessages(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.admin.listMessages({ page, pageSize });
  }

  @Delete('messages/contact/:id')
  archiveContactMessage(@Param('id', ParseIntPipe) id: number) {
    return this.admin.archiveContactMessage(id);
  }

  @Post('artisans')
  createArtisan(@Body() dto: CreateAdminArtisanDto) {
    return this.admin.createArtisan(dto);
  }

  @Get('artisans')
  listArtisans(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
  ) {
    return this.admin.listArtisans(
      Math.max(1, Number(page ?? 1)),
      Math.max(1, Math.min(100, Number(pageSize ?? 20))),
      status,
    );
  }

  @Get('artisans/:id/documents')
  listArtisanDocuments(@Param('id', ParseIntPipe) id: number) {
    return this.admin.listArtisanDocuments(id);
  }

  @Get('artisans/:id/documents/:docId/file')
  async getArtisanDocumentFile(
    @Param('id', ParseIntPipe) id: number,
    @Param('docId', ParseIntPipe) docId: number,
    @Res() res: Response,
  ) {
    const doc = await this.admin.getArtisanDocumentFile(id, docId);
    const upstream = await fetch(doc.fileUrl);
    if (!upstream.ok) {
      throw new NotFoundException({ message: 'Document file is unavailable', code: 'RESOURCE_NOT_FOUND' });
    }
    res.setHeader('Content-Type', upstream.headers.get('content-type') ?? mimeForVerificationType(doc.fileType));
    res.setHeader('Content-Disposition', `inline; filename="verification-${docId}"`);
    return res.send(Buffer.from(await upstream.arrayBuffer()));
  }

  @Patch('artisans/:id/documents/:docId')
  patchArtisanDocument(
    @Param('id', ParseIntPipe) id: number,
    @Param('docId', ParseIntPipe) docId: number,
    @Body()
    body: {
      status?: string;
      action?: string;
      notes?: string;
      adminNotes?: string;
      reason?: string;
    },
  ) {
    return this.admin.patchArtisanDocument(id, docId, body);
  }

  /** Alias for admin UIs that POST accept/reject instead of PATCH. */
  @Post('artisans/:id/documents/:docId')
  postArtisanDocument(
    @Param('id', ParseIntPipe) id: number,
    @Param('docId', ParseIntPipe) docId: number,
    @Body()
    body: {
      status?: string;
      action?: string;
      notes?: string;
      adminNotes?: string;
      reason?: string;
    },
  ) {
    return this.admin.patchArtisanDocument(id, docId, body);
  }

  @Get('artisans/:id')
  getArtisan(@Param('id', ParseIntPipe) id: number) {
    return this.admin.getArtisan(id);
  }

  @Patch('artisans/:id/status')
  patchArtisanStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { status: 'approved' | 'rejected'; reason?: string },
  ) {
    return this.admin.patchArtisanStatus(id, body.status, body.reason);
  }

  @Patch('artisans/:id/custom-order-eligibility')
  setCustomOrderEligibility(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { isEligible: boolean },
  ) {
    const user = req.user as AccessTokenPayload;
    return this.customOrders.setEligibility(user.sub, id, Boolean(body?.isEligible));
  }

  @Patch('artisans/:id/verified')
  setArtisanVerified(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { verified: boolean },
  ) {
    return this.admin.setArtisanVerified(id, Boolean(body?.verified));
  }

  @Delete('artisans/:id')
  @HttpCode(204)
  async removeArtisan(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Query('reason') reason?: string,
  ) {
    const user = req.user as AccessTokenPayload;
    await this.admin.removeArtisan(id, user.sub, reason);
  }

  @Post('products')
  createProduct(@Body() dto: CreateAdminProductDto) {
    return this.admin.createProduct(dto);
  }

  /** Admin product image upload — same Cloudinary folder as artisan product images. */
  @Post('products/upload-image')
  @UseInterceptors(FileInterceptor('file', createMulterOptions('products')))
  uploadProductImage(@UploadedFile() file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    return { url: cloudinaryUrl(file) };
  }

  @Get('products')
  listProducts(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
    @Query('q') q?: string,
    @Query('category') category?: string,
    @Query('sort') sort?: string,
    @Query('createdFrom') createdFrom?: string,
    @Query('createdTo') createdTo?: string,
    @Query('audienceStatus') audienceStatus?: string,
    @Query('revisionStatus') revisionStatus?: string,
  ) {
    return this.admin.listProducts(
      Math.max(1, Number(page ?? 1)),
      Math.max(1, Math.min(100, Number(pageSize ?? 20))),
      status,
      { q, category, sort, createdFrom, createdTo, audienceStatus, revisionStatus },
    );
  }

  @Patch('products/:id/audience')
  updateProductAudience(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateProductAudienceDto,
  ) {
    const user = req.user as AccessTokenPayload;
    return this.admin.updateProductAudience(id, body.designedFor, user.sub);
  }

  @Patch('products/:id/sizing')
  updateProductSizing(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateProductSizingDto,
  ) {
    const user = req.user as AccessTokenPayload;
    return this.admin.updateProductSizing(id, body.designedFor, body.sizeProfiles, user.sub);
  }

  @Post('products/classification/bulk-approve')
  bulkUpdateProductAudience(
    @Req() req: Request,
    @Body() body: BulkUpdateProductAudienceDto,
  ) {
    const user = req.user as AccessTokenPayload;
    return this.admin.bulkUpdateProductAudience(body.items, user.sub);
  }

  @Get('products/:id')
  getProduct(@Param('id') id: string) {
    return this.admin.getProduct(Number(id));
  }

  @Patch('products/:id/status')
  patchProductStatus(
    @Param('id') id: string,
    @Body() body: { status: 'approved' | 'rejected' | 'draft'; reason?: string },
  ) {
    return this.admin.patchProductStatus(Number(id), body.status, body.reason);
  }

  @Delete('products/:id')
  @HttpCode(204)
  async removeProduct(
    @Req() req: Request,
    @Param('id') id: string,
    @Query('reason') reason?: string,
  ) {
    const user = req.user as AccessTokenPayload;
    await this.admin.removeProduct(Number(id), user.sub, reason);
  }

  @Get('reviews')
  listReviews(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.admin.listRecentReviews(
      Math.max(1, Number(page ?? 1)),
      Math.max(1, Math.min(100, Number(pageSize ?? 20))),
    );
  }

  @Get('performance/products')
  productPerformance(@Query() query: Record<string, string>) {
    return this.analytics.adminProducts({ ...query, page: Number(query.page ?? 1), pageSize: Number(query.pageSize ?? 20), artisanId: query.artisanId ? Number(query.artisanId) : undefined });
  }

  @Get('performance/products/:id')
  productPerformanceDetail(@Param('id', ParseIntPipe) id: number, @Query() query: Record<string, string>) { return this.analytics.adminProduct(id, query); }

  @Get('performance/artisans')
  artisanPerformance(@Query() query: Record<string, string>) { return this.analytics.adminArtisans({ ...query, page: Number(query.page ?? 1), pageSize: Number(query.pageSize ?? 20), artisanId: query.artisanId ? Number(query.artisanId) : undefined }); }

  @Get('performance/artisans/:id')
  artisanPerformanceDetail(@Param('id', ParseIntPipe) id: number, @Query() query: Record<string, string>) { return this.analytics.adminArtisan(id, query); }

  @Get('settings/artisan-metrics')
  async artisanMetricVisibility() { const catalogue = { views: 'Total product detail views', uniqueViews: 'Distinct viewing sessions', orders: 'Total genuine orders', completedOrders: 'Completed genuine orders', cancelledOrders: 'Cancelled or rejected orders', conversionRate: 'Orders divided by product views', lastOrderAt: 'Most recent genuine order date', averageRating: 'Average approved customer rating', reviewCount: 'Approved customer review count', revenue: 'Completed-order revenue', disputes: 'Orders with recorded disputes', availability: 'Current stock availability', nextReviewAt: 'Next availability review date' }; const rows = await this.admin.artisanMetricVisibility(); const saved = Object.fromEntries(rows.map((row) => [row.metric, row.enabled])); return { metrics: Object.fromEntries(Object.keys(catalogue).map((metric) => [metric, saved[metric] ?? false])), catalogue }; }

  @Patch('settings/artisan-metrics')
  async updateArtisanMetricVisibility(@Body() body: Record<string, boolean>) { await this.admin.updateArtisanMetricVisibility(body); return this.artisanMetricVisibility(); }

  @Get('product-revisions')
  listProductRevisions(@Query('productId') productId?: string) { return this.admin.listProductRevisions(productId ? Number(productId) : undefined); }

  @Patch('product-revisions/:id')
  decideProductRevision(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @Body() body: { approved: boolean; reason?: string }) {
    return this.admin.decideProductRevision(id, (req.user as AccessTokenPayload).sub, Boolean(body?.approved), body?.reason);
  }

  @Get('users')
  listUsers(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('role') role?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    return this.admin.listUsers(
      Math.max(1, Number(page ?? 1)),
      Math.max(1, Math.min(100, Number(pageSize ?? 20))),
      role,
      status,
      search,
    );
  }

  @Get('users/:id')
  getUser(@Param('id') id: string) {
    return this.admin.getUser(Number(id));
  }

  @Post('users')
  createUser(
    @Body()
    body: {
      name: string;
      email: string;
      phone?: string;
      role: 'customer' | 'artisan' | 'admin';
      temporaryPassword: string;
      businessName?: string;
      category?: string;
    },
  ) {
    return this.admin.createUser(body);
  }

  @Post('finance/staff')
  createFinanceStaff(
    @Req() req: Request,
    @Body() body: { name: string; email: string; temporaryPassword: string; capabilities: string[] },
  ) {
    return this.admin.createFinanceStaff((req.user as AccessTokenPayload).sub, body);
  }

  @Patch('finance/staff/:id')
  updateFinanceStaff(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { capabilities?: string[]; status?: 'active' | 'suspended' },
  ) {
    return this.admin.updateFinanceStaff((req.user as AccessTokenPayload).sub, id, body);
  }

  @Post('users/:id/reset-password')
  resetUserPassword(@Param('id') id: string) {
    return this.admin.resetUserPassword(Number(id));
  }

  @Patch('users/:id/status')
  patchUserStatus(
    @Param('id') id: string,
    @Body() body: { status: 'active' | 'suspended' },
  ) {
    return this.admin.patchUserStatus(Number(id), body.status);
  }

  @Patch('users/:id')
  patchUser(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      email?: string;
      phone?: string;
      businessName?: string;
      category?: string;
      city?: string;
      state?: string;
      about?: string;
    },
  ) {
    return this.admin.patchUser(Number(id), body);
  }

  @Delete('users/:id')
  @HttpCode(200)
  deleteUser(@Req() req: Request, @Param('id') id: string) {
    const user = req.user as AccessTokenPayload;
    return this.admin.deleteUser(Number(id), user.sub);
  }

  @Get('conversations')
  listConversations(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
    @Query('q') q?: string,
  ) {
    return this.conversations.listForAdmin({
      page: Number(page ?? 1),
      pageSize: Number(pageSize ?? 20),
      status,
      q,
    });
  }

  @Post('conversations/bulk-delete')
  @HttpCode(200)
  bulkDeleteConversations(@Body() body: BulkDeleteConversationsDto) {
    return this.conversations.adminBulkDelete(body.ids);
  }

  @Get('conversations/:id')
  getConversation(@Param('id') id: string) {
    return this.conversations.getMessagesForAdmin(Number(id));
  }

  @Post('conversations/:id/reply')
  @UseInterceptors(FileInterceptor('file', createMessageAttachmentMulterOptions()))
  adminReply(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { content?: string; durationMs?: string; clientKey?: string },
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const user = req.user as AccessTokenPayload;
    return this.conversations.adminReply(user, Number(id), body, file);
  }

  @Patch('conversations/:id/status')
  patchConversationStatus(
    @Param('id') id: string,
    @Body() body: { status: 'resolved' | 'needs_follow_up' | 'replied' | 'unread' },
  ) {
    return this.conversations.updateStatus(Number(id), body.status);
  }

  @Delete('conversations/:id')
  @HttpCode(200)
  deleteConversation(@Param('id') id: string) {
    return this.conversations.adminDelete(Number(id));
  }

  @Post('categories')
  createCategory(@Body() dto: CreateCategoryDto) {
    return this.categories.create(dto);
  }

  @Patch('categories/:id')
  updateCategory(@Param('id') id: string, @Body() dto: UpdateCategoryDto) {
    return this.categories.update(id, dto);
  }

  @Delete('categories')
  @HttpCode(200)
  async bulkRemoveCategories(@Body() dto: BulkDeleteCategoriesDto) {
    return this.categories.bulkRemove(dto.ids);
  }

  @Delete('categories/:id')
  @HttpCode(200)
  async removeCategory(@Param('id') id: string) {
    await this.categories.remove(id);
    return { success: true };
  }

  @Get('orders')
  listOrders(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
    @Query('paymentStatus') paymentStatus?: string,
    @Query('q') q?: string,
  ) {
    return this.admin.listOrders({
      page,
      pageSize,
      status,
      paymentStatus,
      q,
    });
  }

  @Get('orders/:id')
  getOrder(@Param('id') id: string) {
    return this.admin.getOrder(Number(id));
  }

  @Patch('orders/:id')
  patchOrder(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.admin.patchOrder(Number(id), body);
  }
}

function mimeForVerificationType(type: string) {
  const normalized = type.toLowerCase();
  return normalized.includes('pdf') ? 'application/pdf' : 'application/octet-stream';
}
